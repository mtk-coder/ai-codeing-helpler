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
    if (path === '/api/tasks/branches')
      return Response.json({ taskIds: [], rows: [], errors: [], ...state.model });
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

const section = (get, label) =>
  [...get('panel').querySelectorAll('details')].find((d) =>
    d.querySelector('summary').textContent.startsWith(label),
  );
const github = {
  status: 'ok',
  projectId: 'P',
  fullName: 'a/b',
  defaultBranch: 'main',
  branches: [{ name: 'main', sha: 'a' }],
  scope: { branchLimit: 30, commitsPerTip: 100 },
  tree: [{ ...node, id: 'main', name: 'main', reason: 'trunk' }],
};

test('仮ブランチの計画は閉じておき、確認が必要なときだけ最初から開く', async (t) => {
  const { state, get } = await fixture(t);
  state.data = github;
  for (const [model, open] of [
    [{}, false],
    [{ base: 'main' }, false],
    [{ base: 'gone' }, true],
    [{ revised: true }, true],
    [{ errors: ['循環しています'] }, true],
  ]) {
    state.model = model;
    get('open').click();
    await tick();
    assert.equal(section(get, '仮ブランチの計画').open, open, JSON.stringify(model));
  }
});

test('既定のブランチを取得できないときと、別案件の応答を区別して示す', async (t) => {
  const { state, get } = await fixture(t);
  state.data = { ...github, tree: [{ ...node, id: 'a', name: 'a', reason: 'no-trunk' }] };
  get('open').click();
  await tick();
  assert.match(get('panel').textContent, /既定のブランチ main を取得できないため/);
  state.data = { ...github, projectId: 'Q' };
  get('open').click();
  await tick();
  assert.equal(get('panel').textContent, '');
  assert.notEqual(get('message').textContent, '');
});

async function localFixture(t, replies) {
  const { panel, get } = await fixture(t);
  const target = {
    activeProjectId: 'P',
    gitRoot: '/selected',
    selectionRevision: 1,
    revision: 'r',
    titles: [['T', '検証']],
  };
  const ref = 'refs/heads/main';
  const snapshot = {
    current: ref,
    branches: [{ ref, sha: 'c' }],
    trees: { local: [{ ...node, id: ref, name: 'main', reason: 'trunk' }], remote: [] },
    links: [],
    ...replies.snapshot,
  };
  let targets = 0;
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/tasks/branches');
    if (JSON.parse(options.body).action === 'localOpen') return Response.json(snapshot);
    return Response.json({ ...target, ...replies.targets?.[targets++] });
  });
  panel.bind({
    projectId: 'P',
    planId: null,
    tasks: [{ id: 'T', title: '検証' }],
    active: () => true,
    current: async () => ({ gitRoot: '/selected' }),
  });
  await tick();
  return get;
}

for (const [state, open] of [
  ['active', false],
  ['snapshot', true],
  ['uncertain', true],
  ['missing', true],
])
  test('タスクとの紐付けは確認が必要なときだけ最初から開く ' + state, async (t) => {
    const links = [{ taskId: 'T', ref: 'refs/heads/main', state, savedSha: 'c', sha: 'c' }];
    const get = await localFixture(t, { snapshot: { links } });
    const area = section(get, 'タスクとの紐付け');
    assert.equal(area.open, open);
    assert.equal(area.querySelector('summary').textContent.includes('確認が必要'), open);
  });

for (const [name, targets] of [
  ['取得前に別案件', [{ activeProjectId: 'Q' }, { activeProjectId: 'Q' }]],
  ['取得前に別の作業ツリー', [{ gitRoot: '/other' }, { gitRoot: '/other' }]],
  ['取得中に別案件', [{}, { activeProjectId: 'Q' }]],
  ['取得中に選択し直し', [{}, { selectionRevision: 2 }]],
  ['取得中にタスクを変更', [{}, { titles: [] }]],
])
  test('照合が一致しない履歴を表示しない ' + name, async (t) => {
    const get = await localFixture(t, { targets });
    assert.equal(get('panel').textContent, '');
    assert.match(get('message').textContent, /変わりました/);
  });

test('既定と違う起点を使うときは、ツリーの前に示す', async (t) => {
  const tree = { ...node, id: 'refs/heads/main', name: 'main', reason: 'trunk' };
  const local = [{ ...tree, assumed: { head: 'develop' } }];
  const get = await localFixture(t, { snapshot: { trees: { local, remote: [] } } });
  const notice = get('panel').firstElementChild;
  assert.match(notice.textContent, /既定のブランチ develop が見つからないため、main を起点/);
});
