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

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('不正なJSONの内容をHTTP応答やサーバー出力に含めない', async (t) => {
  const { repo } = setup(t);
  const cli = fileURLToPath(new URL('../../../app/review.mjs', import.meta.url));
  const child = spawn(process.execPath, [cli, 'serve', repo], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      output += chunk;
    });
  const signal = AbortSignal.timeout(10000);
  while (!output.includes('\n')) await once(child.stdout, 'data', { signal });
  const url = new URL(output.split('Dashboard: ')[1].trim());
  const marker = 'DUMMY_X';
  for (const path of ['/api/projects', '/api/apply']) {
    const response = await fetch(new URL(path, url), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + url.hash.slice(1),
        Origin: url.origin,
        'Content-Type': 'application/json',
      },
      body: marker,
    });
    const text = await response.text();
    assert.equal(text.includes(marker), false);
    assert.equal(response.status, 400);
    assert.deepEqual(JSON.parse(text), { error: 'JSONの形式が不正です。' });
  }
  const closed = once(child, 'close', { signal });
  child.kill();
  await closed;
  assert.equal(output.includes(marker), false);
});
test('セキュリティ検査だけJSON本文を5 MiBまで受け付ける', async (t) => {
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.split('Dashboard: ')[1]);
  });
  let calls = 0;
  const srv = server(
    {},
    0,
    new Map([
      [
        'security',
        ({ body }) => {
          calls++;
          return { chars: body.blocks[0].code.length };
        },
      ],
    ]),
  );
  t.after(() => srv.close());
  await once(srv, 'listening');
  const post = (text, path = '/api/security', origin = base.origin) =>
    fetch(new URL(path, base), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + base.hash.slice(1),
        Origin: origin,
        'Content-Type': 'application/json',
      },
      body: text,
    });
  const json = (action, code) =>
    JSON.stringify({ action, blocks: [{ path: '確認.js', startLine: 1, code }] });
  const text = json('inspect', 'あ'.repeat(4100));
  assert.equal((await post(text, undefined, 'https://outside.example')).status, 403);
  assert.equal((await post(text, '/api/security/other')).status, 413);
  const result = await post(text);
  assert.equal(result.status, 200);
  assert.equal((await result.json()).chars, 4100);
  for (const action of ['inspect', 'create', 'Inspect', undefined, ['inspect']]) {
    const max = action === 'inspect' ? 5242880 : 4096;
    const source = json(action, '日本語');
    for (const delta of [-1, 0, 1]) {
      // 末尾の空白も生の本文に含める。再シリアライズ後のサイズではない。
      const raw = source.padEnd(source.length + max + delta - Buffer.byteLength(source));
      assert.equal(Buffer.byteLength(raw), max + delta);
      const before = calls;
      const response = await post(raw);
      assert.equal(response.status, delta > 0 ? 413 : 200);
      assert.equal(calls, before + (delta > 0 ? 0 : 1));
    }
  }
});

import { updateProjects } from '../../../app/storage/projects.mjs';
test('設計の既存資料の更新だけ4224バイトまで許可する', async (t) => {
  const { repo, aux } = setup(t);
  const c = { root: repo, dir: aux };
  updateProjects(c, (db) =>
    db.projects.push({
      id: 'p',
      records: [],
      links: [],
      documents: [{ id: 'SPEC-' + 'a'.repeat(36) }],
    }),
  );
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.split('Dashboard: ')[1]);
  });
  const srv = server(c, 0, new Map([['design', () => ({ ok: true })]]));
  t.after(() => srv.close());
  await once(srv, 'listening');
  const post = (data, size, query = '') => {
    const raw = JSON.stringify(data);
    const bytes = Buffer.byteLength(raw);
    return fetch(new URL('/api/design' + query, base), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + base.hash.slice(1),
        Origin: base.origin,
        'Content-Type': 'application/json',
      },
      body: raw + ' '.repeat(size - bytes),
    });
  };
  const input = {
    projectId: 'p',
    action: 'update',
    id: 'SPEC-' + 'a'.repeat(36),
    content: 'あ'.repeat(1320),
  };
  const create = {
    projectId: 'p',
    action: 'create',
    type: 'SPEC',
    title: '仕様',
    content: input.content,
  };
  assert.equal((await post(create, 4077)).status, 200);
  assert.equal((await post(input, 4100)).status, 200);
  for (const [data, limit] of [
    [create, 4096],
    [input, 4224],
  ]) {
    assert.equal((await post(data, limit, '?expectedProjectId=p')).status, 200);
    assert.equal((await post(data, limit + 1, '?expectedProjectId=p')).status, 413);
  }
  for (const size of [4223, 4224, 4225])
    assert.equal((await post(input, size)).status, size > 4224 ? 413 : 200);
  for (const data of [
    create,
    ...['create', 'delete', 'plan'].map((action) => ({ ...input, action })),
    { ...input, id: '' },
    { ...input, id: 'SPEC-other' },
    { ...input, projectId: 'q' },
  ]) {
    assert.equal((await post(data, 4096)).status, 200);
    assert.equal((await post(data, 4097)).status, 413);
  }
});
