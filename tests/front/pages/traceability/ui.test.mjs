import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import { setImmediate as settle } from 'node:timers/promises';

test('案件切替後に旧応答を描画しない。要件タイトルはテキストで描画する', async (t) => {
  const root = new URL('../../../../front/', import.meta.url);
  const dom = new JSDOM(
    readFileSync(new URL('pages/traceability/traceability.html', root), 'utf8'),
    { url: 'http://localhost/traceability#synthetic' },
  );
  const { document, location } = dom.window;
  Object.assign(globalThis, { document, location });
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      return next(spec.startsWith('/static/') ? new URL(spec.slice(8), root).href : spec, ctx);
    },
  });
  t.after(() => {
    dom.window.close();
    hooks.deregister();
    delete globalThis.document;
    delete globalThis.location;
  });
  const pending = Promise.withResolvers();
  const result = (projectId) =>
    Response.json({
      projectId,
      planId: '',
      plans: [],
      columns: {},
      targets: [],
      rows: [{ id: 'SPEC-' + projectId, title: '<img>' + projectId, cells: {} }],
    });
  t.mock.method(globalThis, 'fetch', async (path) =>
    path.endsWith('planId=') && path.includes('projectId=first') ? pending.promise : result('next'),
  );
  await import(new URL('pages/traceability/ui.js', root));
  const nav = document.getElementById('app-nav');
  for (const id of ['first', 'next']) {
    Object.assign(nav.dataset, { activeProjectId: id, projectState: 'ready' });
    document.dispatchEvent(new dom.window.Event('ach:project-state'));
  }
  await settle();
  pending.resolve(result('first'));
  await settle();
  assert.match(document.getElementById('rows').textContent, /<img>next/);
  assert.equal(document.querySelector('#rows img'), null);
});
