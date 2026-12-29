import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

test('切替先の資料・設定を文字列として表示する', async (t) => {
  const root = new URL('../../../../front/', import.meta.url);
  const dom = new JSDOM(readFileSync(new URL('pages/projects/projects.html', root), 'utf8'), {
    url: 'http://localhost/projects#sample',
  });
  const { document } = dom.window;
  globalThis.document = document;
  globalThis.location = dom.window.location;
  const hooks = registerHooks({
    resolve(spec, context, next) {
      if (spec.startsWith('/static/')) return next(new URL(spec.slice(8), root).href, context);
      return next(spec, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    dom.window.close();
    delete globalThis.document;
    delete globalThis.location;
  });
  const projects = [
    {
      id: 'a',
      name: '<img>',
      defaults: { rules: ['r'] },
      records: [{ id: 'TASK-a', title: '<img>', status: '完了' }],
    },
  ];
  t.mock.method(globalThis, 'fetch', async (path) =>
    Response.json(path === '/api/pages' ? ['/projects'] : { projects, activeProjectId: 'a' }),
  );
  await import(new URL('layouts/nav.js', root));
  await import(new URL('pages/projects/ui.js', root));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(document.querySelector('img'), null);
  assert.match(document.querySelector('#records').textContent, /完了/);
  assert.match(document.querySelector('textarea').value, /rules/);
  assert.equal(document.querySelector('#back').hash, '#sample');
  document.querySelector('#add').click();
  assert.equal(document.querySelector('#trace').hidden, true);
  assert.equal(document.querySelector('textarea').value, '{}');
});
