import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

test('現在地と導入済み画面のリンクだけを表示する', async (t) => {
  const dom = new JSDOM('<div id="app-nav"></div>', { url: 'http://localhost/tasks#sample' });
  const { document } = dom.window;
  globalThis.document = document;
  globalThis.location = dom.window.location;
  const root = new URL('../../../front/', import.meta.url);
  const hooks = registerHooks({
    resolve(spec, context, next) {
      return next(spec.startsWith('/static/') ? new URL(spec.slice(8), root).href : spec, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    dom.window.close();
    delete globalThis.document;
    delete globalThis.location;
  });
  const state = { projects: [], activeProjectId: null };
  t.mock.method(globalThis, 'fetch', async (path) =>
    Response.json(path === '/api/pages' ? ['/tasks', '/projects'] : state),
  );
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
