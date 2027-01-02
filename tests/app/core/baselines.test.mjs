import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixedDigest, soundBaseline, textItem, unsoundBaselines } from '../../../app/core/baselines.mjs';

const version = 'a'.repeat(64);
const row = (change = {}) => {
  const items = [
    { id: 'SPEC-1', title: '受付', version },
    { id: 'UML-1', title: '', version: 'b'.repeat(64) },
  ];
  const texts = { nonfunctional: { version: 'c'.repeat(64), value: 'd'.repeat(64) } };
  return { items, texts, fixed: fixedDigest({ items, texts }), ...change };
};

test('固定した資料と版の一覧が、固定した時のままかを確かめる', () => {
  assert.equal(soundBaseline(row()), true);
  assert.equal(soundBaseline(JSON.parse(JSON.stringify(row()))), true);
  // 名前や解除の記録は、どの版を使うかを変えない。
  assert.equal(soundBaseline({ ...row(), title: 1, released: 'x' }), true);
  const { items, texts } = row();
  for (const broken of [
    null,
    'x',
    [],
    {},
    row({ fixed: undefined }),
    row({ items: null }),
    row({ items: 'x' }),
    row({ items: items.slice(1) }),
    row({ items: [null, items[1]] }),
    row({ items: [{ ...items[0], version: version.slice(1) }, items[1]] }),
    row({ items: [{ ...items[0], version: 'e'.repeat(64) }, items[1]] }),
    row({ items: [{ ...items[0], id: 'SPEC-2' }, items[1]] }),
    row({ texts: null }),
    row({ texts: {} }),
    row({ texts: { nonfunctional: { ...texts.nonfunctional, version: null } } }),
  ])
    assert.equal(soundBaseline(broken), false, JSON.stringify(broken));
  // 照合値まで作り直されていても、版として読めない値は正しいとしない。
  const odd = [{ id: 'SPEC-1', title: '', version: 'zz' }];
  assert.equal(
    soundBaseline({ items: odd, texts, fixed: fixedDigest({ items: odd, texts }) }),
    false,
  );
});

test('保存済みの版を読めるよう、非機能要件の版の ID を変えない', () => {
  assert.equal(textItem('nonfunctional'), 'NONFUNCTIONAL');
});

test('読めない基準の版の件数は、配列でない記録も1件と数える', () => {
  assert.equal(unsoundBaselines([]), 0);
  assert.equal(unsoundBaselines([row(), row({ fixed: 'x' }), null]), 2);
  for (const value of [null, {}, 'x']) assert.equal(unsoundBaselines(value), 1);
});
