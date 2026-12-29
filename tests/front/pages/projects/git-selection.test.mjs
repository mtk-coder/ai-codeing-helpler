import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { confirmSelection } from '../../../../front/pages/projects/git-selection.js';

test('確認欄は入力を文字として示し、合成クリックを拒否して再照合で閉じる', async (t) => {
  const dom = new JSDOM();
  const { document, HTMLDialogElement, Event } = dom.window;
  globalThis.document = document;
  t.after(() => {
    delete globalThis.document;
    dom.window.close();
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function (value) {
    this.returnValue = value;
    this.dispatchEvent(new Event('close'));
  };
  const result = confirmSelection('<img>', true);
  assert.equal(document.querySelector('img'), null);
  assert.equal(document.querySelector('p').textContent, '<img>');
  assert.equal(document.querySelector('button').autofocus, true);
  document.querySelector('button:last-child').click();
  assert.ok(document.querySelector('dialog'));
  document.dispatchEvent(new Event('ach:project-state'));
  assert.equal(await result, false);
  assert.equal(document.querySelector('dialog'), null);
});
