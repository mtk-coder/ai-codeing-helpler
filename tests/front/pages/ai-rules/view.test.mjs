import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { createView } from '../../../../front/pages/ai-rules/view.js';

function fixture(t) {
  const file = new URL('../../../../front/pages/ai-rules/ai-rules.html', import.meta.url);
  const dom = new JSDOM(readFileSync(file, 'utf8'));
  t.after(() => dom.window.close());
  const { document } = dom.window;
  return { view: createView(document), get: (id) => document.getElementById(id) };
}

test('履歴の表示順は元の配列を変えず、非表示の記録と未検証の本文を区別する', (t) => {
  const { view, get } = fixture(t);
  const list = get('history');
  const instructions = Object.freeze(
    ['a', 'b'].map((id) => ({
      id,
      createdAt: '2026-01-01',
      ai: 'Claude',
      instruction: id,
    })),
  );
  view.renderHistory(list, {
    instructions,
    hiddenCount: 1,
    results: [
      {
        instructionId: 'b',
        resultId: 'r',
        status: 'success',
        targetPaths: [],
        changeIds: [],
        text: '<img src=x>',
      },
    ],
  });
  assert.deepEqual(
    [...list.querySelectorAll('textarea')].map((box) => box.value),
    ['b', '<img src=x>', 'a'],
  );
  assert.equal(list.querySelector('img'), null);
  assert.match(list.textContent, /指示 1 件/);
  view.renderHistory(list, { instructions: [], hiddenCount: 2 });
  assert.equal(list.querySelector('details'), null);
  assert.match(list.textContent, /指示 2 件/);
});

test('送信候補は重複と禁止範囲を除き、接続解除時に古い候補を消す', (t) => {
  const { view, get } = fixture(t);
  const draft = {
    ai: 'Codex',
    taskId: 't',
    policy: { allowedPaths: ['src/'], deniedPaths: ['src/private/'] },
  };
  const targets = { t: ['src/a', 'src/a', 'src/PRIVATE/x', 'src2/b'] };
  view.renderTargets(draft, targets, true);
  assert.deepEqual(
    [...get('targets').querySelectorAll('input')].map((box) => box.value),
    ['src/a'],
  );
  view.renderTargets(draft, targets, false);
  assert.ok(get('external').disabled);
  assert.equal(get('targets').childElementCount, 0);
});

test('添付機能の欠落・描画失敗時も下書きを HTML として実行しない', (t) => {
  const { view, get } = fixture(t);
  const input = { action: 'create', kind: 'RULE', title: '規約', text: '<img src=x>' };
  get('render').open = true;
  for (const attachments of [
    undefined,
    {
      renderMarkdown() {
        throw new Error('失敗');
      },
    },
  ]) {
    view.renderDraft(input, 'P', attachments);
    assert.match(get('markdown').textContent, /原文を表示/);
    assert.ok(get('markdown').textContent.endsWith(input.text));
    assert.equal(get('markdown').querySelector('img'), null);
  }
});
