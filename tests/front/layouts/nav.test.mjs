import { test } from 'node:test';
import assert from 'node:assert/strict';
import { navigationPage, root } from '../../helpers/front.mjs';

test('現在地と導入済み画面のリンクだけを表示する', async (t) => {
  const document = navigationPage(t, '<div id="app-nav"></div>');
  await import(new URL('layouts/nav.js', root));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(document.querySelector('[aria-current=page]').pathname, '/tasks');
  assert.deepEqual(
    [...document.querySelectorAll('.track a')].map((a) => a.pathname + a.search + a.hash),
    ['/projects?view=manage#sample', '/tasks?view=list#sample'],
  );
  assert.ok(document.querySelector('select').disabled);
  const button = document.querySelector('[aria-controls=app-guide]');
  const guide = document.querySelector('#app-guide');
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(guide.hidden, false);
  button.click();
  assert.equal(guide.hidden, true);
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(document.querySelector('details'), null);
});
