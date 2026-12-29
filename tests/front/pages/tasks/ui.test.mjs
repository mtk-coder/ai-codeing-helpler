import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function setup(t) {
  const root = new URL('../../../../front/', import.meta.url);
  const dom = new JSDOM(readFileSync(new URL('pages/tasks/tasks.html', root), 'utf8'), {
    url: 'http://localhost/tasks#sample',
  });
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  const nav = dom.window.document.getElementById('app-nav');
  function publish(projectState, activeProjectId = '') {
    Object.assign(nav.dataset, { projectState, activeProjectId });
    nav.dispatchEvent(new dom.window.Event('ach:project-state', { bubbles: true }));
  }
  publish('ready', 'p&1');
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
  const state = {
    active: 'p&1',
    posts: [],
    result: { tasks: [], counts: { done: 0 }, total: 0, percent: 0, resume: [] },
  };
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    paths.push([path, options.headers.Authorization]);
    if (path === '/api/projects') {
      assert.equal(options.cache, 'no-store');
      if (state.projects) return state.projects();
      return Response.json({
        activeProjectId: state.active,
        projects: [{ id: 'p&1', name: '<img>' }],
      });
    }
    if (path === '/api/design?projectId=p%261')
      return Response.json({
        plans: [
          { id: 'a', title: '計画' },
          { id: 'b', title: '別計画' },
        ],
      });
    if (options.method === 'POST') {
      state.posts.push(JSON.parse(options.body));
      if (state.respond) return state.respond();
    } else if (state.read) return state.read(path);
    return Response.json(state.result);
  });
  await import(new URL('pages/tasks/ui.js?' + encodeURIComponent(t.name), root));
  await tick();
  assert.deepEqual(
    paths.map(([path]) => path),
    [
      '/api/projects',
      '/api/design?projectId=p%261',
      '/api/projects',
      '/api/tasks?projectId=p%261&planId=a',
      '/api/projects',
    ],
  );
  assert.ok(paths.every(([, auth]) => auth === 'Bearer sample'));
  assert.equal(globalThis.document.querySelector('img'), null);
  return {
    state,
    publish,
    window: dom.window,
    get: (id) => globalThis.document.getElementById(id),
  };
}
test('計画切替後に別タブでプロジェクトが変更されたら送信しない', async (t) => {
  const { state, get } = await setup(t);
  get('plan').value = 'b';
  get('plan').onchange();
  await tick();
  get('generate').click();
  await tick();
  assert.deepEqual(state.posts, [{ action: 'generate', projectId: 'p&1', planId: 'b' }]);
  state.active = 'other';
  get('generate').click();
  await tick();
  assert.equal(state.posts.length, 1);
  assert.ok(get('workspace').hidden);
  assert.match(get('message').textContent, /再読込/);
});
test('保存中の二重送信と切替後の応答混入を防ぐ', async (t) => {
  const { state, get } = await setup(t);
  let finish;
  state.respond = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  get('generate').click();
  get('generate').click();
  await tick();
  assert.equal(state.posts.length, 1);
  state.active = 'other';
  finish(Response.json({ ...state.result, total: 50 }));
  await tick();
  assert.ok(get('workspace').hidden);
  assert.doesNotMatch(get('summary').textContent, /50/);
});
test('競合時は入力内容を残してメッセージを文字列で表示する', async (t) => {
  const { state, get } = await setup(t);
  state.respond = () => Response.json({ error: '<img>先行作業が未完了です' }, { status: 409 });
  get('title').value = '準備';
  get('save').click();
  await tick();
  assert.equal(get('title').value, '準備');
  assert.equal(get('message').textContent, '<img>先行作業が未完了です');
  assert.equal(globalThis.document.querySelector('img'), null);
  assert.equal(get('workspace').inert, false);
});

test('作成結果が不明なら一覧取得を再試行し、確認までは作成を受け付けない', async (t) => {
  const { state, get } = await setup(t);
  state.respond = () => {
    throw new TypeError('接続切断');
  };
  const reads = [];
  state.read = (path) => {
    reads.push(path);
    if (reads.length === 1) throw new TypeError('接続切断');
    return Response.json(state.result);
  };
  get('title').value = '新規';
  get('save').click();
  await tick();
  assert.match(get('message').textContent, /保存結果が不明.*一覧の取得に失敗/);
  assert.ok(get('workspace').inert);
  assert.ok(get('confirm-result').hidden);
  get('save').click();
  get('edit').requestSubmit();
  await tick();
  assert.equal(state.posts.length, 1);
  get('retry').click();
  await tick();
  assert.deepEqual(reads, Array(2).fill('/api/tasks?projectId=p%261&planId=a'));
  assert.match(get('latest').textContent, /タスクはありません/);
  get('edit').requestSubmit();
  await tick();
  assert.equal(state.posts.length, 1);
  get('confirm-result').click();
  await tick();
  assert.equal(get('workspace').inert, false);
  assert.equal(get('title').value, '');
  get('title').value = '新規';
  get('save').click();
  await tick();
  assert.equal(state.posts.length, 2);
});

test('サーバーエラー後の再取得中に切り替わった場合は対象の一覧を表示しない', async (t) => {
  const { state, get } = await setup(t);
  state.respond = () => Response.json({ error: 'エラー' }, { status: 502 });
  state.read = () => {
    state.active = 'other';
    return Response.json({ ...state.result, tasks: [{ id: '秘密', title: '前の計画' }] });
  };
  get('title').value = '新規';
  get('save').click();
  await tick();
  assert.ok(get('recovery').hidden);
  assert.ok(get('workspace').hidden);
  assert.equal(get('latest').textContent, '');
  assert.match(get('message').textContent, /切り替わりました/);
});

test('切替開始時に停止し、送信前の照合が遅れて完了しても送らない', async (t) => {
  const { state, get, publish } = await setup(t);
  const delayed = Promise.withResolvers();
  state.projects = () => delayed.promise;
  get('generate').click();
  publish('switching');
  assert.ok(get('workspace').inert);
  publish('error');
  get('generate').click();
  state.projects = null;
  publish('loading');
  publish('ready', state.active);
  await tick();
  assert.equal(get('workspace').hidden, false);
  delayed.resolve(Response.json({ activeProjectId: state.active }));
  await tick();
  assert.equal(state.posts.length, 0);
});

test('復帰時の不一致は一度だけ再同期を求め、再確認まで停止する', async (t) => {
  const { state, get, publish, window } = await setup(t);
  let requests = 0;
  window.document.addEventListener('ach:project-resync', () => {
    requests++;
    if (requests === 1) publish('ready', 'p&1');
  });
  state.active = 'other';
  window.dispatchEvent(new window.Event('focus'));
  await tick();
  assert.equal(requests, 1);
  assert.ok(get('workspace').hidden);
  get('generate').click();
  assert.equal(state.posts.length, 0);
  state.active = 'p&1';
  publish('ready', state.active);
  await tick();
  assert.equal(get('workspace').inert, false);
});

test('切替前の遅延応答を破棄し、再同期後も保存結果の確認を求める', async (t) => {
  const { state, get, publish } = await setup(t);
  const delayed = Promise.withResolvers();
  state.respond = () => delayed.promise;
  get('title').value = '新規';
  get('save').click();
  await tick();
  publish('switching');
  publish('error');
  publish('ready', state.active);
  await tick();
  assert.ok(get('workspace').hidden);
  delayed.resolve(Response.json({ ...state.result, total: 50 }));
  await tick();
  assert.doesNotMatch(get('summary').textContent, /50/);
  assert.equal(get('recovery').hidden, false);
  get('edit').requestSubmit();
  await tick();
  assert.equal(state.posts.length, 1);
});

test('保存直後にプロジェクトを照合できなければ停止し、再読込で確認画面を復旧する', async (t) => {
  const { state, get } = await setup(t);
  state.respond = () => {
    state.projects = () => {
      throw new Error('通信失敗');
    };
    return Response.json(state.result);
  };
  get('title').value = '試作';
  get('save').click();
  await tick();
  assert.ok(get('workspace').hidden);
  assert.match(get('message').textContent, /再読込/);
  get('edit').requestSubmit();
  state.projects = null;
  get('refresh').click();
  await tick();
  assert.equal(get('recovery').hidden, false);
  assert.match(get('target').textContent, /試作/);
  assert.equal(state.posts.length, 1);
});
