import test from 'node:test';
import assert from 'node:assert/strict';
import { javascript } from '../../../../app/services/testing/javascript.mjs';

test('配列の長さと範囲内の固定添字以外のメンバー参照を許可しない', () => {
  const read = (expr) =>
    javascript.compile('export function f(a){return ' + expr + ';}', 'f').execute([[2, 4]]);
  assert.equal(read('a[0] + a[1] + a.length'), 8);
  for (const expr of [
    'a[2]',
    'a["length"]',
    'a.__proto__',
    'a.constructor',
    'a[0].valueOf',
    'a.map(x=>x)',
    'a[1+0]',
    'a[0]()',
  ])
    assert.throws(() => read(expr));
});
