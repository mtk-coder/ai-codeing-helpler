import test from 'node:test';
import assert from 'node:assert/strict';
import { frontPage, root } from '../../../helpers/front.mjs';

const spec = { id: 'SPEC-1', title: '<img>', version: 'v2', checkedAt: null };
const row = (state, extra = {}) => ({ ...spec, state, changed: true, missed: false, ...extra });

test('状態ごとの案内と操作を示し、差分に出ない変更を知らせる', async (t) => {
  const dom = frontPage(t, '<div></div>');
  const { mountDesignCheck, tell } = await import(new URL('pages/design/design-check.js', root));
  const box = dom.window.document.querySelector('div');
  const calls = [];
  const show = (check) =>
    mountDesignCheck(box, check, {
      openSpec: (s) => calls.push(s.id),
      confirm: (c) => calls.push(c.state),
    });
  const buttons = () => [...box.querySelectorAll('button')].map((b) => b.textContent);

  show({ state: 'stale', specs: [row('stale', { missed: true }), row('ok', { id: 'SPEC-2' })] });
  assert.deepEqual(buttons(), ['変更内容を見る', '見直して確認済みにする']);
  assert.match(box.textContent, /2回以上変わっています/);
  assert.equal(box.querySelector('img'), null);
  for (const button of box.querySelectorAll('button')) button.click();
  assert.deepEqual(calls, ['SPEC-1', 'stale']);
  tell(box, '変わりました');
  assert.equal(dom.window.document.activeElement.textContent, '変わりました');

  // 確認した版の本文が残っていれば、全部の変更を見られると案内する。
  const confirmed = { digest: 'd', no: 3, kept: true };
  show({ state: 'stale', specs: [row('stale', { missed: true, changed: false, confirmed })] });
  assert.match(box.textContent, /第3版の仕様書で確認しました.*すべて見られます/);
  assert.doesNotMatch(box.textContent, /2回以上/);
  assert.equal(buttons()[0], '変更内容を見る');

  show({ state: 'unrecorded', specs: [row('unrecorded', { changed: false })] });
  assert.deepEqual(buttons(), ['仕様書を開く', '現在の版で確認済みにする']);
  assert.doesNotMatch(box.textContent, /2回以上|要再確認/);

  show({ state: 'ok', specs: [row('ok', { checkedAt: '2026-01-02T03:04:05.000Z' })] });
  assert.deepEqual(buttons(), []);
  assert.match(box.textContent, /前回の確認 2026/);

  // 名前と、仕様書ごとのこれまでの確認を示す。以前の記録の名前は推測しない。
  const at = '2026-01-02T03:04:05.000Z';
  const history = [{ at, name: '田中', specs: ['<img>'] }, { at, specs: [] }];
  show({ state: 'stale', specs: [row('stale', { checkedAt: at, checkedBy: '田中' })], history });
  assert.match(box.textContent, /前回の確認 2026.*名前 田中/);
  assert.match(box.textContent, /これまでの確認 2件.*名前 田中：<img>.*名前の記録なし：仕様書の記録なし/);
  assert.match(box.textContent, /名前なしで記録します/);
  assert.equal(box.querySelector('img'), null);

  // 対応する仕様書がない設計書と、状態を持たない資料には欄を出さない。
  for (const check of [{ state: 'none', specs: [] }, undefined]) {
    show(check);
    assert.equal(box.childElementCount, 0);
  }
  tell(box, '欄がなくても失敗しない');
});
