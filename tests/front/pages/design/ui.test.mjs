import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { setImmediate as settle } from 'node:timers/promises';
import { JSDOM } from 'jsdom';

const root = new URL('../../../../front/', import.meta.url);
const spec = {
  id: 'SPEC-1',
  type: 'SPEC',
  title: '<img>',
  content: '条件',
  sourceIds: [],
  specIds: ['SPEC-1'],
};

async function page(t, { documents = [], active = 'a', post } = {}) {
  const dom = new JSDOM(readFileSync(new URL('pages/design/design.html', root), 'utf8'), {
    url: 'http://localhost/design#sample',
  });
  globalThis.document = dom.window.document;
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
  const state = { active, requests: [], posts: [] };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    state.requests.push(url);
    assert.equal(options.headers.Authorization, 'Bearer sample');
    if (url === '/api/projects')
      return Response.json({
        activeProjectId: state.active,
        projects: [
          { id: 'a', name: 'A' },
          { id: 'b', name: 'B' },
        ],
      });
    if (url === '/api/design?projectId=a') return Response.json({ documents, plans: [] });
    assert.equal(url, '/api/design');
    const data = JSON.parse(options.body);
    state.posts.push(data);
    return post(data);
  });
  await import(new URL('pages/design/ui.js?' + encodeURIComponent(t.name), root));
  await settle();
  return { get: (id) => dom.window.document.getElementById(id), state };
}

test('未選択なら資料を読まずプロジェクト管理へ案内する', async (t) => {
  const { get, state } = await page(t, { active: null });
  assert.deepEqual(state.requests, ['/api/projects']);
  assert.equal(get('projects').hash, '#sample');
  assert.equal(get('workspace').hidden, true);
});

test('切替後は編集中の資料を送らず、古い一覧を隠す', async (t) => {
  const { get, state } = await page(t, { documents: [spec] });
  assert.equal(get('workspace').querySelector('img'), null);
  assert.equal(get('title').value, '<img>');
  state.active = 'b';
  get('content').value = '別の内容';
  get('save').click();
  await settle();
  assert.equal(get('workspace').hidden, true);
  assert.equal(state.posts.length, 0);
  assert.match(get('status').textContent, /変わりました/);
});

test('更新は差分のみ。連打とバイト超過を防ぎ、拒否時は入力を維持する', async (t) => {
  const { get, state } = await page(t, {
    documents: [spec],
    post: () => Response.json({ error: '参照中です' }, { status: 409 }),
  });
  get('content').value = '文'.repeat(1500);
  get('save').click();
  assert.match(get('error').textContent, /4224/);
  get('content').value = '更新';
  get('save').click();
  get('save').click();
  await settle();
  assert.deepEqual(state.posts, [
    { action: 'update', projectId: 'a', id: spec.id, content: '更新' },
  ]);
  assert.equal(get('content').value, '更新');
  assert.equal(get('error').textContent, '参照中です');
});

test('図は仕様に紐付く出典を必須とし、保存応答を失ったら再送を止める', async (t) => {
  const { get, state } = await page(t, {
    documents: [spec, { ...spec, id: 'DESIGN-1', type: 'DESIGN', specIds: [] }],
    post: () => {
      throw new Error('network');
    },
  });
  get('add').click();
  get('type').value = 'FLOW';
  get('type').onchange();
  get('title').value = '流れ';
  get('content').value = '開始';
  get('save').click();
  assert.match(get('error').textContent, /出典/);
  assert.equal(get('choices').childElementCount, 1);
  get('choices').querySelector('input').click();
  get('save').click();
  await settle();
  assert.deepEqual(state.posts, [
    {
      projectId: 'a',
      action: 'create',
      type: 'FLOW',
      title: '流れ',
      content: '開始',
      sourceIds: [spec.id],
    },
  ]);
  assert.equal(get('workspace').hidden, true);
  assert.match(get('status').textContent, /保存結果/);
  get('editor').requestSubmit();
  await settle();
  assert.equal(state.posts.length, 1);
});

test('並べ替えで依存先を維持し、先行工程番号で送信して保存済みIDを表示する', async (t) => {
  const { get, state } = await page(t, {
    documents: [spec],
    post: (data) =>
      Response.json({
        ...data,
        id: 'PLAN-1',
        specIds: [spec.id],
        steps: data.steps.map((s, i) => ({
          id: 'STEP-' + (i + 1),
          title: s.title,
          dependsOn: s.dependsOn.map((n) => 'STEP-' + n),
        })),
      }),
  });
  get('plans').click();
  get('title').value = '実装';
  get('choices').querySelector('input').click();
  for (const [i, name] of ['検証', '準備', '保存'].entries()) {
    if (i) get('append').click();
    const input = get('steps').children[i].querySelector('input');
    input.value = name;
    input.oninput();
  }
  const step = (i) => get('steps').children[i];
  step(2).querySelector('input[type=checkbox]').click();
  step(0).querySelectorAll('button')[1].click();
  assert.equal(step(1).querySelectorAll('button')[1].disabled, true);
  assert.equal(step(1).querySelectorAll('button')[2].disabled, true);
  get('save').click();
  await settle();
  assert.deepEqual(state.posts[0].steps, [
    { title: '準備', dependsOn: [] },
    { title: '検証', dependsOn: [] },
    { title: '保存', dependsOn: [2] },
  ]);
  assert.match(get('detail').textContent, /STEP-3依存先\s工程 2\s検証/);
});
