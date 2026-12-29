import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

test('検査の入力制限、二重送信防止、エラー非開示と異なるプロジェクトの応答破棄', async (t) => {
  const root = new URL('../../../../front/', import.meta.url);
  const dom = new JSDOM(readFileSync(new URL('pages/security/security.html', root), 'utf8'), {
    url: 'http://localhost/security#fixture-auth',
  });
  const { window } = dom;
  const { document } = window;
  Object.assign(globalThis, { window, document, location: window.location });
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      return next(spec.startsWith('/static/') ? new URL(spec.slice(8), root).href : spec, ctx);
    },
  });
  t.after(() => {
    hooks.deregister();
    window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.location;
  });
  const data = {
    projectId: 'A',
    checks: { permission: '権限' },
    tables: [{ id: 'T', name: '<img>', items: ['permission'] }],
    results: [],
  };
  const project = {
    name: '合成',
    id: 'A',
    records: [
      { id: 'CHANGE-old', status: 'superseded' },
      { id: 'CHANGE-1', title: '変更', status: 'applied' },
      { id: 'SPEC-1' },
    ],
  };
  const requests = [];
  const marker = 'synthetic-body';
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    requests.push({ path, options });
    if (path === '/api/projects')
      return Response.json({ activeProjectId: 'A', projects: [project] });
    if (!options.body) return Response.json(data);
    return Response.json({ error: marker }, { status: 409 });
  });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const id = (key) => document.getElementById(key);
  await import(new URL('pages/security/ui.js', root));
  await tick();
  assert.equal(id('target').options.length, 2);
  assert.equal(document.querySelector('img'), null);
  id('table').value = 'T';
  id('table').onchange();
  id('target').value = 'CHANGE-1';
  id('target').onchange();
  const code = document.querySelector('textarea');
  const path = document.querySelector('.path');
  code.value = marker;
  path.value = '../oops';
  id('inspect').click();
  assert.match(id('message').textContent, /相対パス/);
  path.value = 'sample.js';
  code.value = 'あ'.repeat(180000);
  id('inspect').click();
  assert.match(id('message').textContent, /512 KiB/);
  assert.equal(requests.length, 2);
  code.value = marker;
  id('inspect').click();
  id('inspect').click();
  assert.equal(document.querySelector('textarea').value, '');
  await tick();
  assert.equal(requests.length, 3);
  for (const { path, options } of requests) {
    assert.ok(['/api/projects', '/api/security'].includes(path));
    assert.equal(options.headers.Authorization, 'Bearer fixture-auth');
  }
  assert.deepEqual(JSON.parse(requests[2].options.body), {
    projectId: 'A',
    action: 'inspect',
    tableId: 'T',
    changeId: 'CHANGE-1',
    blocks: [{ path: 'sample.js', startLine: 1, code: marker }],
  });
  assert.equal(id('workspace').hidden, true);
  assert.doesNotMatch(document.body.innerHTML, /synthetic-body|fixture-auth|CHANGE-1/);
  data.projectId = 'B';
  id('retry').click();
  await tick();
  assert.equal(id('workspace').hidden, true);
  assert.equal(id('project').textContent, '');
  data.projectId = 'A';
  data.results.push({
    id: 'SEC-a',
    changeId: 'CHANGE-1',
    table: data.tables[0],
    specIds: [],
    checkedAt: '2026-12-01T00:00:00Z',
    needsRecheck: true,
    findings: [],
  });
  id('retry').click();
  await tick();
  assert.equal(id('workspace').hidden, false);
  assert.match(id('results').textContent, /要再確認.*候補 0 件/);
  window.dispatchEvent(new window.Event('pagehide'));
  assert.equal(id('results').textContent, '');
  assert.equal(document.querySelector('textarea'), null);
});
