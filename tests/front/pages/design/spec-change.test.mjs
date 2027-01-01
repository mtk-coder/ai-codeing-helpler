import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountImpact } from '../../../../front/pages/design/spec-change.js';

test('分析し直す間は選択済みの旧結果を消し、失敗時は理由を表示する', async (t) => {
  const dom = new JSDOM('<div></div>');
  globalThis.document = dom.window.document;
  t.after(() => {
    dom.window.close();
    delete globalThis.document;
  });
  const root = dom.window.document.querySelector('div');
  const result = {
    changes: [{ side: '新', line: 1, text: '入力必須' }],
    missing: [],
    targets: [{ id: 'DESIGN-1', kind: '設計', certainty: '確定', title: '確認欄' }],
    plans: [{ id: 'PLAN-1', title: '計画' }],
  };
  let pending = Promise.withResolvers();
  const api = () => pending.promise;
  let current = true;
  mountImpact(root, { id: 'SPEC-a', type: 'SPEC' }, 'A', api, () => current);
  const analyze = () => root.querySelector('button').onclick();
  const first = analyze();
  pending.resolve(result);
  await first;
  const input = root.querySelector('input');
  input.checked = true;
  input.onchange();

  pending = Promise.withResolvers();
  const second = analyze();
  assert.equal(root.querySelector('input'), null);
  assert.ok(!root.textContent.includes('入力必須'));
  // 状態は、操作を止める範囲の外で読み取れる。
  const status = root.querySelector('[role=status]');
  assert.equal(status.textContent, '分析しています。');
  const inert = (el) => !!el && (!!el.inert || inert(el.parentElement));
  assert.ok(!inert(status));
  assert.ok(inert(root.querySelector('button')));
  pending.resolve(result);
  await second;
  assert.equal(root.querySelector('input').checked, false);
  assert.ok(!inert(root.querySelector('input')) && !inert(root.querySelector('button')));
  assert.ok(!root.textContent.includes('分析しています。'));

  pending = Promise.withResolvers();
  const third = analyze();
  pending.reject(new Error('作業対象を再確認してください。'));
  await third;
  assert.ok(root.textContent.includes('作業対象を再確認してください。'));
  assert.ok(!root.textContent.includes('分析しています。'));

  // 応答時に案件を確認中なら、結果を出さず、理由と次の操作を示す。
  pending = Promise.withResolvers();
  const fourth = analyze();
  current = false;
  pending.resolve(result);
  await fourth;
  assert.match(status.textContent, /結果を表示していません。もう一度「影響を分析」/);
  assert.equal(root.querySelector('input'), null);
  assert.ok(!root.textContent.includes('入力必須'));

  current = true;
  pending = Promise.withResolvers();
  const fifth = analyze();
  pending.resolve(result);
  await fifth;
  assert.equal(status.textContent, '');
  assert.ok(root.querySelector('input'));
});

test('分析を待つ間に閉じても結果と失敗を開いて示し、省略と未確認は見出しに残す', async (t) => {
  const dom = new JSDOM('<div></div>');
  globalThis.document = dom.window.document;
  t.after(() => {
    dom.window.close();
    delete globalThis.document;
  });
  const root = dom.window.document.querySelector('div');
  let pending;
  mountImpact(
    root,
    { id: 'SPEC-a', type: 'SPEC' },
    'A',
    () => pending.promise,
    () => true,
  );
  const fold = root.querySelector('details');
  async function analyze(finish) {
    pending = Promise.withResolvers();
    fold.open = true;
    const done = root.querySelector('button').onclick();
    fold.open = false;
    finish();
    await done;
    assert.equal(fold.open, true);
  }
  await analyze(() =>
    pending.resolve({ changes: [], missing: ['試験'], targets: [], plans: [], partial: true }),
  );
  assert.equal(
    fold.querySelector('summary .fold-note').textContent,
    '未確認 1件・差分は一部省略',
  );
  await analyze(() => pending.reject(new Error('作業対象を再確認してください。')));
  assert.ok(root.textContent.includes('作業対象を再確認してください。'));
});

test('分析中の仕様切替後に応答を表示しない', async (t) => {
  const dom = new JSDOM('<div></div>');
  globalThis.document = dom.window.document;
  t.after(() => {
    dom.window.close();
    delete globalThis.document;
  });
  const root = dom.window.document.querySelector('div');
  const pending = Promise.withResolvers();
  mountImpact(
    root,
    { id: 'SPEC-a', type: 'SPEC' },
    'A',
    () => pending.promise,
    () => true,
  );
  const done = root.querySelector('button').onclick();
  mountImpact(root, null);
  pending.resolve({ changes: [], missing: [], targets: [] });
  await done;
  assert.equal(root.textContent, '');
});
