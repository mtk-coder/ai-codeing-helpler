import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

test('導入済み画面と許可した資産だけを配信する', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'navigation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(new URL('../../app/', import.meta.url), join(dir, 'app'), { recursive: true });
  const { server } = await import(pathToFileURL(join(dir, 'app/server/web.mjs')));
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.split('Dashboard: ')[1]);
  });
  const srv = server({}, 0);
  t.after(() => srv.close());
  await once(srv, 'listening');
  const get = (path) =>
    fetch(new URL(path, base), { headers: { Authorization: 'Bearer ' + base.hash.slice(1) } });
  assert.equal((await fetch(new URL('/api/pages', base))).status, 403);
  assert.equal((await get('/static/pages/inspection/ui.css')).status, 404);
  assert.deepEqual(await (await get('/api/pages')).json(), []);
  const rules = 'front/pages/ai-rules';
  cpSync(new URL('../../' + rules, import.meta.url), join(dir, rules), { recursive: true });
  assert.deepEqual(await (await get('/api/pages')).json(), ['/ai-rules.html']);
  for (const [path, type] of [
    ['/ai-rules.html', 'text/html'],
    ['/ai-rules.js', 'text/javascript'],
    ['/static/pages/ai-rules/view.js', 'text/javascript'],
    ['/static/pages/ai-rules/ui.css', 'text/css'],
  ]) {
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), type + '; charset=utf-8');
  }
  assert.equal((await get('/static/pages/ai-rules/ui.js')).status, 404);
  for (const name of [
    'projects',
    'inspection',
    'knowledge',
    'design',
    'tasks',
    'security',
    'testing',
    'consistency',
    'other',
  ]) {
    const folder = join(dir, 'front/pages', name);
    mkdirSync(folder, { recursive: true });
    for (const [file, path, type] of [
      [name + '.html', '/' + name, 'text/html'],
      ['ui.css', '/static/pages/' + name + '/ui.css', 'text/css'],
      ['ui.js', '/static/pages/' + name + '/ui.js', 'text/javascript'],
    ]) {
      writeFileSync(join(folder, file), name + file);
      const response = await get(path);
      if (name === 'other') {
        assert.equal(response.status, 404);
        continue;
      }
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), type + '; charset=utf-8');
      assert.equal(await response.text(), name + file);
    }
  }
  assert.equal((await (await get('/api/pages')).json()).length, 9);
  const settings = join(dir, 'front/pages/settings');
  mkdirSync(settings);
  writeFileSync(join(settings, 'settings.html'), 'settings');
  assert.equal(await (await get('/settings')).text(), 'settings');
  assert.ok((await (await get('/api/pages')).json()).includes('/settings'));
  assert.equal((await get('/static/pages/settings/ui.js')).status, 404);
});
