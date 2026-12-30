import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { runCandidateTests } from '../../../../app/services/testing/candidate.mjs';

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
