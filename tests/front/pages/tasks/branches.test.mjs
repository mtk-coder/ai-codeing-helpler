import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const node = {
  parent: null,
  same: [],
  either: [],
  unclear: [],
  into: null,
  commits: [{ sha: 'c'.repeat(40), subject: '<img>', date: null }],
  total: 1,
  merges: false,
};
async function fixture(t) {
  const root = new URL('../../../../front/', import.meta.url);
  const dom = new JSDOM(readFileSync(new URL('pages/tasks/tasks.html', root), 'utf8'), {
    url: 'http://localhost/tasks#sample',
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
  const { branchPanel } = await import(new URL('pages/tasks/branches.js', root));
  const panel = branchPanel();
  const get = (id) => dom.window.document.getElementById('branch-' + id);
  const state = { data: { status: 'disconnected' } };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(options.headers.Authorization, 'Bearer sample');
    if (path === '/api/github/history?projectId=P') return Response.json(await state.data);
    if (path === '/api/tasks/branches') return Response.json({ taskIds: [], rows: [], errors: [] });
    throw new Error('unexpected');
  });
  panel.bind({
    tasks: [],
    projectId: 'P',
    planId: 'plan',
    active: () => true,
    current: async () => true,
  });
  return { state, panel, get };
}

test('未接続・権限不足・取得制限・古い応答から予定を表示しない', async (t) => {
  const { state, panel, get } = await fixture(t);
  for (const status of ['disconnected', 'forbidden', 'unlinked', 'limited', 'stale']) {
    state.data = { status };
    get('open').click();
    await tick();
    assert.equal(get('link').hidden, false);
    assert.equal(get('panel').textContent, '');
  }
  const deferred = Promise.withResolvers();
  state.data = deferred.promise;
  get('open').click();
  await tick();
  panel.reset();
  deferred.resolve({ status: 'forbidden' });
  await tick();
  assert.equal(get('message').textContent, '');
  assert.equal(get('link').hidden, true);
});

test('親が複数でも分岐元を推測せず範囲外を明示し、実名はテキスト表示', async (t) => {
  const { state, get } = await fixture(t);
  state.data = {
    status: 'partial',
    projectId: 'P',
    fullName: 'a/b',
    defaultBranch: 'main',
    branches: [{ name: '<img>', sha: 'a' }],
    commits: [{ sha: 'a', parents: ['b', 'c'] }],
    scope: { branchLimit: 30, commitsPerTip: 100 },
    reason: 'truncated',
    moreBranches: false,
    tree: [{ ...node, id: '<img>', name: '<img>', reason: 'range', cut: true }],
  };
  get('open').click();
  await tick();
  const panel = get('panel');
  assert.match(panel.textContent, /一部のみ取得/);
  panel.querySelector('.branch-name').click();
  assert.match(panel.textContent, /分岐元は決められません/);
  assert.match(get('scope').textContent, /a\/b の 1 本/);
  assert.equal(panel.querySelector('img'), null);
  assert.equal(panel.querySelector('select').value, '');
  assert.equal(panel.querySelector('.anchor'), null);
});

test('Gitなし、計画なし、稼働中の案件往復・再選択による遅延応答破棄', async (t) => {
  const { panel, get } = await fixture(t);
  get('local').click();
  await tick();
  assert.match(get('message').textContent, /作業ツリー/);
  const state = {
    activeProjectId: 'P',
    gitRoot: '/selected',
    selectionRevision: 4,
    revision: 'r',
    titles: [],
  };
  const snapshot = {
    current: null,
    head: 'c',
    branches: [{ ref: 'refs/remotes/test/<img>', sha: 'b' }],
    trees: {
      local: [{ ...node, id: 'HEAD', name: '(HEAD 分離)', reason: 'range', cut: true }],
      remote: [{ ...node, id: 'refs/remotes/test/<img>', name: 'test/<img>', reason: 'range' }],
    },
    links: [],
    truncated: true,
    limit: 1,
  };
  let delay;
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/tasks/branches');
    const body = JSON.parse(options.body);
    assert.equal(body.planId, null);
    if (body.action === 'localTarget') return Response.json(state);
    return Response.json(delay ? await delay.promise : snapshot);
  });
  const bind = () => {
    panel.reset();
    panel.bind({
      projectId: 'P',
      planId: null,
      tasks: [],
      active: () => true,
      current: async () => state,
    });
  };
  bind();
  await tick();
  assert.match(get('panel').textContent, /HEAD 分離/);
  assert.match(get('panel').textContent, /履歴の一部だけを読み取りました/);
  assert.equal(get('panel').querySelector('.branch-tree button').textContent, '* (HEAD 分離)');
  get('panel').querySelector('.branch-tree button').click();
  assert.match(get('panel').textContent, /これより古い履歴は取得していません/);
  assert.match(get('panel').textContent, /このコミットを直接開いています/);
  assert.equal(get('panel').querySelector('img'), null);
  delay = Promise.withResolvers();
  bind();
  await tick();
  state.selectionRevision++;
  delay.resolve(snapshot);
  await tick();
  assert.equal(get('panel').textContent, '');
  assert.match(get('message').textContent, /変わり/);
  delay = Promise.withResolvers();
  bind();
  await tick();
  panel.reset();
  delay.resolve(snapshot);
  await tick();
  assert.equal(get('message').textContent, '');
  assert.equal(get('panel').textContent, '');
});
