import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, launch } from '../../helpers/review.mjs';

test('review page serves its styles and scripts without an API token', async (t) => {
  const { repo } = setup(t);
  const { url } = await launch(t, repo);
  const request = (path) => fetch(new URL(path, url));
  const html = await (await request('/')).text();
  assert.match(html, /承認してこの工程を適用/);
  for (const path of ['/shared/base.css', '/ui.css']) {
    assert.ok(html.includes('href="' + path + '"'));
    const css = await request(path);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /^text\/css/);
  }
  const js = await (await request('/ui.js')).text();
  assert.match(js, /approved:true/);
  for (const path of [
    '/static/api/client.js',
    '/static/components/markdown.js',
    '/static/utils/dom.js',
  ]) {
    const module = await request(path);
    assert.equal(module.status, 200);
    assert.match(module.headers.get('content-type'), /^text\/javascript/);
  }
});

import { once } from 'node:events';
import { server } from '../../../app/server/web.mjs';

test('非同期APIの応答と個別の本文上限', async (t) => {
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.split('Dashboard: ')[1]);
  });
  const handler = async ({ url, body }) => {
    if (url.pathname.endsWith('/missing')) return;
    if (url.pathname.endsWith('/error')) throw new Error('失敗');
    return { size: body.length };
  };
  const srv = server(
    {},
    0,
    new Map([
      ['implementation', handler],
      ['tasks', handler],
    ]),
  );
  t.after(() => srv.close());
  await once(srv, 'listening');
  const post = (path, size) =>
    fetch(new URL('/api/' + path, base), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + base.hash.slice(1),
        Origin: base.origin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify('x'.repeat(size - 2)),
    });
  for (const path of [
    'implementation/impact',
    'implementation/propose',
    'implementation/apply',
    'tasks',
    'implementation/other',
    'apply',
  ]) {
    const max = ['apply', 'tasks', 'implementation/other'].includes(path) ? 4096 : 2 * 1024 * 1024;
    assert.equal((await post(path, max)).status, path === 'apply' ? 400 : 200);
    assert.equal((await post(path, max + 1)).status, 413);
  }
  assert.equal((await post('tasks/missing', 2)).status, 404);
  assert.equal((await post('tasks/error', 2)).status, 409);
});
