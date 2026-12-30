import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { runCandidateTests, validateTest } from '../../../../app/services/testing/candidate.mjs';

const allowed = { taskId: 'TASK-a', path: 'price.js', exportName: 'double', input: 3, expected: 6 };
const program = 'export function double(x) { return x * 2; }';
const files = (source) => new Map([[allowed.path, source]]);
const run = (source, tests = [allowed]) => runCandidateTests(tests, files(source));

test('期待文字列が存在しても実際の戻り値が違えば失敗する。許可・対象がなければ未実施', () => {
  assert.equal(run(program).status, 'passed');
  assert.equal(run('export function double(x) { return x === 0 ? 6 : x + 2; }').status, 'failed');
  assert.equal(run('export function double(x) { return "6"; }').status, 'failed');
  assert.equal(
    run('export function double(x){ if (x < 0) return 0; return x + x; }', [
      allowed,
      { ...allowed, input: -2, expected: 0 },
    ]).status,
    'passed',
  );
  assert.equal(run(program, []).status, 'skipped');
  assert.equal(run(program, [{ ...allowed, path: 'other.js' }]).status, 'skipped');
  assert.equal(run(program, [{ ...allowed, command: 'bad' }]).status, 'skipped');
  assert.equal(
    run(program, [{ taskId: 'TASK-a', path: 'price.js', contains: 'return' }]).status,
    'skipped',
  );
});
test('候補内の未到達コードを含め、通信・ファイル・グローバル参照や動的実行を評価しない', () => {
  for (const source of [
    'import "node:fs";' + program,
    'globalThis.flag=1;' + program,
    'export function double(x) { return true ? 6 : fetch("bad"); }',
    'export function double(x) { while(true){} return 6; }',
    ...[
      'x.constructor',
      'process.env',
      'new Function("return 6")()',
      '/x/',
      'eval("6")',
      'this',
      'import("node:fs")',
    ].map((expression) => 'export function double(x) { return ' + expression + '; }'),
    ' '.repeat(8193) + program,
    'export function double(x) { return ' + 'x+'.repeat(100) + '0; }',
  ]) {
    const result = run(source);
    assert.equal(result.status, 'skipped');
    assert.doesNotMatch(result.details.join(''), /process|fetch|constructor|Function|node:fs/);
  }
});
test('構文解析環境のない構成は実行済みとしない', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'candidate-runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  cpSync(new URL('../../../../app/', import.meta.url), root, { recursive: true });
  const isolated = await import(pathToFileURL(join(root, 'services/testing/candidate.mjs')));
  const result = isolated.runCandidateTests([allowed], files(program));
  assert.equal(result.status, 'skipped');
  assert.match(result.details[0], /構文解析環境/);
});

test('input の配列は1引数として保持し、args との併記・秘密・過剰な引数を拒否', () => {
  const source = 'export function double(a){return a[0]*a[1];}';
  assert.equal(run(source, [{ ...allowed, input: [2, 3] }]).status, 'passed');
  assert.equal(
    run('export function double(a){return a;}', [{ ...allowed, input: [2, 3], expected: [2, 3] }])
      .status,
    'passed',
  );
  for (const item of [
    { ...allowed, args: [2, 3] },
    { ...allowed, input: ['secret=x'] },
    { ...allowed, input: [[1]] },
    { ...allowed, language: 'shell' },
  ])
    assert.equal(run(source, [item]).status, 'skipped');
});

for (const [language, path, signature, zero] of [
  [
    'javascript',
    'a.js',
    'export function f(x,y) { return x-y; }',
    'export function f(){return 8;}',
  ],
  [
    'typescript',
    'a.ts',
    'export function f(x: number,y: number): number { return x-y; }',
    'export function f(): number {return 8;}',
  ],
  ['python', 'a.py', 'def f(x,y):\n    return x-y', 'def f():\n    return 8'],
])
  test(language + ' の引数なし・複数引数・順序・不一致と未対応を区別', () => {
    const check = (args, source = signature, overrides = {}) =>
      runCandidateTests(
        [
          {
            taskId: allowed.taskId,
            path,
            language,
            exportName: 'f',
            args,
            expected: 8,
            ...overrides,
          },
        ],
        new Map([[path, source]]),
      );
    assert.equal(check([], zero).status, 'passed');
    assert.equal(check([10, 2]).status, 'passed');
    assert.equal(check([2, 10]).status, 'failed');
    assert.equal(check([10, 2], signature.replace('x-y', 'x+y')).status, 'failed');
    for (const args of [[], [10], [10, 2, 0]]) assert.match(check(args).details[0], /未実施.*個数/);
    for (const args of [null, 'x', Array(17).fill(2), [{}], [['secret=x']]])
      assert.equal(check(args).status, 'skipped');
    assert.equal(check([10, 2], signature.replace('x-y', 'run(x)')).status, 'skipped');
    assert.equal(check([10, 2], signature, { language: 'unknown' }).status, 'skipped');
    assert.equal(check(['10', 2]).status, 'skipped');
    assert.equal(check([10, 2], signature, { path: 'code.rb' }).status, 'skipped');
    if (language !== 'javascript') {
      assert.equal(check([10, 2], signature, { language: 'javascript' }).status, 'skipped');
    }
  });

test('宣言ファイルは言語の明示・省略を問わず定義を拒否し、保存済みなら未実施', () => {
  const source = 'export function double(x: number): number { return x * 2; }';
  for (const path of [
    'a.d.ts',
    'a.D.TS',
    'types/X.d.mts',
    'a.D.CTS',
    'style.d.css.ts',
    'a.d.foo.bar.Ts',
    'a.d..ts',
    '.d.ts',
  ]) {
    for (const test of [
      { ...allowed, path },
      { ...allowed, path, language: 'typescript' },
    ]) {
      assert.throws(() => validateTest(test), /宣言ファイル/);
      const result = runCandidateTests([test], new Map([[path, source]]));
      assert.equal(result.status, 'skipped');
      assert.match(result.details[0], /未実施.*宣言ファイル/);
    }
  }
  for (const path of ['math.ts', 'types.d.ts/math.ts', 'add.ts', 'd.ts']) {
    assert.equal(
      runCandidateTests([{ ...allowed, path }], new Map([[path, source]])).status,
      'passed',
    );
  }
});
