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

test('レビューの要再確認は、資料が変わった場合と、控えを読めず確かめられない場合を分けて示す', async (t) => {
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
  const target = (id, extra) => ({
    column: 'review', id, title: id, planId: '', specIds: ['SPEC-a'], state: '要再確認', evidence: '', ...extra,
  });
  const item = (id) => ({ id, state: '要再確認', automatic: true });
  const items = ['INSPECTION-a', 'INSPECTION-b'].map(item);
  const review = { items, state: '要再確認', gaps: [], missing: true };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      projectId: 'p',
      planId: '',
      plans: [],
      columns: { review: 'レビュー' },
      targets: [target('INSPECTION-a'), target('INSPECTION-b', { unreadable: true })],
      rows: [{ id: 'SPEC-a', title: '仕様', cells: { review } }],
    }),
  );
  await import(new URL('pages/traceability/ui.js', root).href + '?recheck');
  const nav = document.getElementById('app-nav');
  Object.assign(nav.dataset, { activeProjectId: 'p', projectState: 'ready' });
  document.dispatchEvent(new dom.window.Event('ach:project-state'));
  await settle();
  await settle();
  document.querySelector('dialog').showModal = () => {};
  document.querySelector('#rows button[data-state]').click();
  await settle();
  await settle();
  const texts = [...document.querySelectorAll('#proof details details')].map((d) => d.textContent);
  const shown = (id) => texts.find((text) => text.includes(id));
  assert.match(shown('INSPECTION-a'), /関係する設計資料の本文が変わりました/);
  assert.match(shown('INSPECTION-b'), /読めないため、本文が変わったか確かめられません/);
  assert.doesNotMatch(shown('INSPECTION-b'), /本文が変わりました/);
});
