import test from 'node:test';
import assert from 'node:assert/strict';
import { numericLanguages } from '../../../../app/services/testing/arithmetic.mjs';
import { checkFunction } from '../../../../app/services/review/ai-result.mjs';

for (const [lang, path, signature] of [
  ['typescript', 'math.ts', 'export function diff(a: number, b: number): number { return EXPR; }'],
  ['python', 'math.py', 'def diff(a: int, b: int) -> int:\n    return EXPR\n'],
])
  test(lang + ' は引数順・優先順位と本文範囲を検査し、未定義の構文を拒否', () => {
    const code = (expr) => signature.replace('EXPR', expr);
    const compile = (expr) => numericLanguages[lang].compile(code(expr), 'diff');
    assert.equal(compile('a - b * 3').execute([8, 2]), 2);
    assert.equal(compile('(a - b) * 3').execute([8, 2]), 18);
    assert.equal(compile('-a + b').execute([8, 2]), -6);
    assert.throws(() => compile('a + b').execute([true, 1]));
    for (const expr of [
      'a / b',
      'a % b',
      'a ** b',
      'a // b',
      'a.b',
      'a(b)',
      'other',
      'a; b',
      'a\nb',
      '0x10',
      '01',
      '1.5',
      'a +',
      'a -- b',
      '().__class__',
      'fetch("x")',
      '__import__("os")',
      'a = b',
    ]) {
      assert.throws(() => compile(expr), expr);
    }
    const check = (next) => checkFunction(code('a - b'), next, ['diff'], path);
    assert.doesNotThrow(() => check(code('b - a')));
    assert.throws(() => check(code('b - a').replace('diff', 'other')));
    assert.throws(() => check(code('b - a').replace('(a', '(x')));
    assert.throws(() => check(code('b - a') + '\n' + code('a')));
    assert.throws(() => check(code('a') + '\nprint(1)'));
    assert.throws(() =>
      checkFunction(code('a'), code('b'), ['diff'], path, [{ path, exportName: 'other' }]),
    );
  });

test('Python の整数精度と改行、TypeScript の自動セミコロン挿入を推測しない', () => {
  const py = (expr) =>
    numericLanguages.python
      .compile('def f(x):\n    return ' + expr, 'f')
      .execute([Number.MAX_SAFE_INTEGER]);
  assert.throws(() => py('x + 1 - 1'));
  assert.throws(() => py('x\n    + 1'));
  assert.throws(() =>
    numericLanguages.typescript.compile('export function f(): number { return  \n1; }', 'f'),
  );
});
