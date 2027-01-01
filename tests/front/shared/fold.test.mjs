import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { bindFold, createFold, entryFolds, reveal, savedFold } from '../../../front/shared/fold.js';

function page(t, options = { url: 'http://localhost/' }) {
  const dom = new JSDOM('<main></main>', options);
  globalThis.document = dom.window.document;
  t.after(() => {
    dom.window.close();
    delete globalThis.document;
  });
  return dom.window;
}

test('見出しを押した開閉だけを一覧名で記録し、作り直しても戻さない', (t) => {
  const window = page(t);
  const first = createFold('sample-a', '<img>');
  window.document.querySelector('main').append(first.element);
  assert.ok(first.element.open);
  assert.equal(first.label.textContent, '<img>');
  first.element.open = false;
  assert.equal(savedFold('sample-a'), true);
  first.element.open = true;
  first.element.querySelector('summary').click();
  assert.equal(savedFold('sample-a'), false);
  assert.equal(createFold('sample-a', '名前').element.open, false);
  assert.equal(window.sessionStorage.getItem('ach-folds'), '{"sample-a":false}');
});

test('最初に閉じる欄と、名前を切り替える欄を分けて記録する', (t) => {
  const window = page(t);
  const main = window.document.querySelector('main');
  main.innerHTML = '<details><summary>一覧</summary><input></details>';
  const details = main.firstChild;
  let name = 'sample-b';
  bindFold(details, () => name, false);
  assert.equal(details.open, false);
  details.querySelector('input').value = '入力';
  details.querySelector('summary').click();
  name = 'sample-c';
  assert.equal(savedFold('sample-b', false), true);
  assert.equal(savedFold(name, false), false);
  details.querySelector('summary').click();
  assert.equal(details.querySelector('input').value, '入力');
});

test('保存領域を使えないときも表示中は状態を保つ', (t) => {
  page(t, {});
  const fold = createFold('sample-d', '一覧');
  globalThis.document.querySelector('main').append(fold.element);
  fold.element.querySelector('summary').click();
  assert.equal(savedFold('sample-d'), false);
});

test('結果を示すときは外側の欄もすべて開き、閉じた記録は変えない', (t) => {
  const window = page(t);
  const [outer, inner, other] = ['outer', 'inner', 'other'].map((name) =>
    createFold('sample-' + name, name),
  );
  const message = window.document.createElement('p');
  inner.element.append(message);
  outer.element.append(window.document.createElement('div'), other.element);
  outer.element.querySelector('div').append(inner.element);
  window.document.querySelector('main').append(outer.element);
  for (const fold of [inner, other, outer]) fold.element.querySelector('summary').click();
  assert.ok(!outer.element.open && !inner.element.open);
  reveal(message);
  assert.ok(outer.element.open && inner.element.open);
  assert.equal(other.element.open, false);
  assert.equal(savedFold('sample-outer'), false);
  assert.equal(savedFold('sample-inner'), false);
  reveal(window.document.createElement('p'));
});

test('一覧の中の項目は、作り直しても開閉を保ち、ID を保存しない', (t) => {
  const window = page(t);
  const folds = entryFolds();
  const entry = (id, initial) => {
    const details = window.document.createElement('details');
    details.append(window.document.createElement('summary'));
    window.document.querySelector('main').replaceChildren(details);
    return folds(details, id, initial);
  };
  assert.equal(entry('RUN-1').open, false);
  assert.equal(entry('RUN-2', true).open, true);
  entry('RUN-1').querySelector('summary').click();
  assert.equal(entry('RUN-1').open, true);
  assert.equal(entry('RUN-3').open, false);
  assert.ok(entry('RUN-1').classList.contains('fold'));
  assert.equal(window.sessionStorage.getItem('ach-folds'), null);
});
