import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { handle } from '../../../app/server/github.mjs';
import { openRegistry, readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import { setup as temporary, git } from '../../helpers/review.mjs';
import { fixture, mockGitHub } from '../../helpers/github.mjs';

function setup(t, c = fixture(t)) {
  const mock = mockGitHub();
  const session = {};
  const url = new URL('http://localhost/api/github');
  t.mock.timers.enable({ apis: ['Date'], now: 10000 });
  let version;
  async function run(action, fields = {}, key = session) {
    const data = await handle(
      {
        session: key,
        c,
        url,
        method: action ? 'POST' : 'GET',
        body: { version, action, ...fields },
      },
      mock.fetch,
      'fake',
    );
    assert.ok(!JSON.stringify(data).includes('hidden-'));
    if (key === session && data.version) version = data.version;
    return data;
  }
  async function login() {
    await run();
    await run('login');
    t.mock.timers.tick(1000);
    return run('poll');
  }
  const history = (query = 'projectId=PROJECT-1') =>
    handle(
      { c, session, method: 'GET', url: new URL('/api/github/history?' + query, url) },
      mock.fetch,
      'fake',
    );
  return { c, run, mock, login, history };
}

test('GitHub Appの許可を毎回確認し、確認済みの一致案件だけ保存', async (t) => {
  const { c, run, mock, login } = setup(t);
  assert.equal((await login()).login, 'sample');
  assert.equal((await run(undefined, {}, {})).login, undefined);
  assert.equal((await run('list')).list.rows.length, 1);
  assert.ok((await run('detail', { id: 7 })).error);
  const { detail } = await run('detail', { id: 5 });
  assert.equal(detail.issues.rows.length, 1);
  assert.ok(detail.pulls.rows[0].review && detail.pulls.rows[0].draft);
  assert.equal(detail.ci.result, 'success');
  assert.equal(detail.projects[0].linked, false);
  const input = { id: 5, projectId: 'PROJECT-1' };
  assert.ok((await run('link', input)).error);
  assert.equal(readProjects(c).projects[0].githubRepositoryId, undefined);
  input.confirmed = true;
  git(c.root, 'remote', 'set-url', 'origin', 'https://github.com.evil.test/team/repo');
  assert.ok((await run('link', input)).error);
  git(c.root, 'remote', 'set-url', 'origin', 'https://github.com/team/repo.git');
  assert.equal((await run('link', input)).detail.projects[0].done, 1);
  assert.ok(!JSON.stringify(readProjects(c)).includes('hidden-'));
  mock.invalid = true;
  assert.match((await run('list')).error, /失効/);
  assert.equal((await run()).login, undefined);
});

test('改名前の remote は配布元の同一 ID と新しい正式名の両方を要求する', async (t) => {
  const { c, run, mock, login } = setup(t);
  const name = 'mtk-coder/waterfall-dev-assistant';
  const old = 'mtk-coder/ai-codeing-helpler';
  const id = 1512866348;
  const fetch = mock.fetch;
  let allowed = { id, full_name: name };
  mock.fetch = (url, options) => {
    if (new URL(url).pathname === '/user/installations/8/repositories')
      return Response.json({ repositories: [allowed] });
    return fetch(String(url).replace('/repos/' + allowed.full_name + '/', '/repos/team/repo/'), options);
  };
  git(c.root, 'remote', 'set-url', 'origin', 'git@github.com:' + old + '.git');
  await login();
  const input = { id, projectId: 'PROJECT-1', confirmed: true };
  assert.equal((await run('link', input)).detail.projects[0].linked, true);
  git(c.root, 'remote', 'set-url', 'origin', 'https://github.com/' + old);
  assert.equal((await run('detail', { id })).detail.projects[0].linked, true);
  for (allowed of [{ id: 5, full_name: name }, { id, full_name: 'team/repo' }, { id: 5, full_name: old }])
    assert.ok((await run('link', { ...input, id: allowed.id })).error);
  assert.equal(readProjects(c).projects[0].githubRepositoryId, id);
});

test('Issue は担当者の有無だけを返し、欠損・未割り当て・複数担当を区別する', async (t) => {
  const { run, mock, login } = setup(t);
  await login();
  mock.delay = Promise.resolve(
    Response.json([
      { number: 1, title: '不明' },
      { number: 2, title: '未割当', assignees: [] },
      { number: 3, title: '担当あり', assignees: [{ login: 'hidden-user' }, {}] },
      { number: 4, title: 'PR', pull_request: {}, assignees: [] },
    ]),
  );
  const { detail } = await run('detail', { id: 5 });
  assert.deepEqual(detail.issues.rows, [
    { number: 1, title: '不明', assigned: null },
    { number: 2, title: '未割当', assigned: false },
    { number: 3, title: '担当あり', assigned: true },
  ]);
});

test('取消・slow_down・別ユーザー認証後に旧応答を破棄', async (t) => {
  const { run, mock, login } = setup(t);
  mock.poll = { error: 'slow_down' };
  assert.equal((await login()).wait, 6000);
  await run('poll');
  assert.equal(mock.calls.length, 2);
  assert.equal((await run('cancel')).code, undefined);
  delete mock.poll;
  await login();
  let resolve;
  mock.delay = new Promise((r) => {
    resolve = r;
  });
  const pending = run('detail', { id: 5 });
  await setImmediate();
  assert.equal(mock.calls.at(-1)[1], '/repos/team/repo/issues');
  await run('logout');
  mock.login = 'another';
  await login();
  resolve(Response.json([]));
  assert.deepEqual(await pending, { stale: true });
  assert.equal((await run()).login, 'another');
  t.mock.timers.tick(28800000);
  assert.equal((await run()).login, undefined);
});

test('承認直後の取消は同じ認証試行に限る', async (t) => {
  const { run, login } = setup(t);
  await run();
  const { version } = await run('login');
  t.mock.timers.tick(1000);
  assert.equal((await run('poll')).login, 'sample');
  assert.equal((await run('cancel', { version })).login, undefined);
  await login();
  assert.equal((await run('cancel', { version })).login, 'sample');
});

const link = { id: 5, projectId: 'PROJECT-1', confirmed: true };
const sha = 'a'.repeat(40);

async function linked(t) {
  const ctx = setup(t);
  const { mock, login, run } = ctx;
  const fetch = mock.fetch;
  mock.contents = 'read';
  mock.fetch = async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/branches')) return Response.json([{ name: 'main', commit: { sha } }]);
    if (path.endsWith('/commits')) {
      await mock.during?.();
      return Response.json([{ sha, parents: [], message: 'hidden-text' }]);
    }
    const response = await fetch(url, options);
    if (path === '/user/installations') {
      const data = await response.json();
      data.installations[0].permissions.contents = mock.contents;
      return Response.json(data);
    }
    if (path.endsWith('/repositories')) {
      const data = await response.json();
      data.repositories.push({ id: 6, full_name: 'team/second', default_branch: 'main' });
      return Response.json(data);
    }
    return response;
  };
  await login();
  await run('link', link);
  return ctx;
}

test('履歴は選択案件のみ。追加指定、未接続、未紐付けは外部要求しない', async (t) => {
  const { history, login, mock } = setup(t);
  assert.deepEqual(await history(), { status: 'disconnected' });
  await login();
  const count = mock.calls.length;
  for (const query of [
    'projectId=other',
    'projectId=PROJECT-1&id=5',
    'projectId=PROJECT-1&projectId=x',
    '',
  ])
    assert.deepEqual(await history(query), { status: 'stale' });
  assert.deepEqual(await history(), { status: 'unlinked' });
  assert.equal(mock.calls.length, count);
});

test('確認済みの履歴には照合用の世代と必要な項目だけを返す', async (t) => {
  const { c, history, run, mock } = await linked(t);
  const { githubLinkVersion } = readProjects(c).projects[0];
  assert.match(githubLinkVersion, /^[a-f0-9-]{36}$/);
  assert.deepEqual(await history(), {
    status: 'ok',
    projectId: link.projectId,
    selectionRevision: 1,
    githubLinkVersion,
    version: (await run()).version,
    repositoryId: 5,
    fullName: 'team/repo',
    defaultBranch: 'main',
    scope: { branchLimit: 30, commitsPerTip: 100 },
    truncated: false,
    moreBranches: false,
    branches: [{ name: 'main', sha }],
    commits: [{ sha, parents: [], subject: '', date: null }],
    tree: [
      {
        id: 'main',
        name: 'main',
        parent: null,
        reason: 'trunk',
        same: [],
        either: [],
        unclear: [],
        into: null,
        cut: false,
        commits: [{ sha, subject: '', date: null }],
        total: 1,
        merges: false,
      },
    ],
  });
  updateProjects(c, (db) => {
    delete db.projects[0].githubLinkVersion;
  });
  assert.equal((await history()).githubLinkVersion, null);
  mock.contents = undefined;
  assert.deepEqual(await history(), { status: 'forbidden' });
  mock.contents = 'read';
  git(c.root, 'remote', 'remove', 'origin');
  assert.deepEqual(await history(), { status: 'unlinked' });
});

test('取得中の案件往復、再紐付け往復、別アカウント、期限切れで履歴を破棄', async (t) => {
  const { c, mock, run, login, history } = await linked(t);
  mock.during = () => {
    for (const id of [null, link.projectId])
      updateProjects(c, (db) => {
        db.activeProjectId = id;
      });
  };
  assert.deepEqual(await history(), { status: 'stale' });
  git(c.root, 'remote', 'add', 'other', 'git@github.com:team/second.git');
  mock.during = async () => {
    await run('link', { ...link, id: 6 });
    await run('link', link);
  };
  const before = readProjects(c).projects[0].githubLinkVersion;
  assert.deepEqual(await history(), { status: 'stale' });
  assert.notEqual(readProjects(c).projects[0].githubLinkVersion, before);
  mock.during = async () => {
    await run('logout');
    mock.login = 'another';
    await login();
  };
  assert.deepEqual(await history(), { status: 'stale' });
  assert.equal((await run()).login, 'another');
  mock.during = () => t.mock.timers.tick(28800000);
  assert.deepEqual(await history(), { status: 'stale' });
});

test('最後に許可とリモートを再確認し、失効なら接続を破棄', async (t) => {
  const { c, mock, history, run } = await linked(t);
  mock.during = () => {
    mock.contents = undefined;
  };
  assert.deepEqual(await history(), { status: 'forbidden' });
  mock.contents = 'read';
  mock.during = () => git(c.root, 'remote', 'remove', 'origin');
  assert.deepEqual(await history(), { status: 'stale' });
  mock.fetch = async () => new Response('hidden', { status: 401 });
  assert.deepEqual(await history(), { status: 'disconnected' });
  assert.equal((await run()).login, undefined);
});

test('配布設定と上書き。未設定や未認証の操作では外部要求なし', async () => {
  const app = { clientId: 'public-test', slug: 'test-app' };
  for (const [override, config, expected, slug] of [
    ['', app, 'public-test', 'test-app'],
    ['custom', app, 'custom'],
    ['', { ...app, slug: '../other' }],
    ['', { ...app, clientId: '' }],
  ]) {
    const session = {};
    const url = new URL('http://localhost/api/github');
    const ids = [];
    const run = (body) =>
      handle(
        { session, url, method: body ? 'POST' : 'GET', body },
        (url, options) => {
          ids.push(options.body.get('client_id'));
          return Response.json({ device_code: 'hidden', user_code: 'ABC-DEF', expires_in: 30 });
        },
        override,
        config,
      );
    const status = await run();
    assert.equal(status.configured, !!expected);
    assert.equal(status.slug, slug);
    for (const action of ['list', 'detail', 'poll'])
      await run({ version: status.version, action, id: 5 });
    assert.deepEqual(ids, []);
    await run({ version: status.version, action: 'login' });
    assert.deepEqual(ids, expected ? [expected] : []);
  }
});

test('案件の切替中に返った詳細は表示も紐付けもしない', async (t) => {
  const { c, mock, login, run } = setup(t);
  await login();
  let release;
  mock.delay = new Promise((resolve) => {
    release = resolve;
  });
  const pending = run('link', link);
  await setImmediate();
  assert.equal(mock.calls.at(-1)[1], '/repos/team/repo/issues');
  for (const id of [null, link.projectId])
    updateProjects(c, (db) => {
      db.activeProjectId = id;
    });
  release(Response.json([]));
  assert.match((await pending).error, /案件/);
  assert.equal(readProjects(c).projects[0].githubRepositoryId, undefined);
});

test('ローカル進捗は表示時の案件・リポジトリ・Issue と版を照合し SQLite 再起動後も分離する', async (t) => {
  const { repo, aux } = temporary(t);
  const c = openRegistry(null, aux);
  const other = temporary(t).repo;
  updateProjects(c, (db) => {
    db.projects = [repo, other].map((directory, i) => ({
      id: 'PROJECT-' + (i + 1),
      name: '案件' + i,
      directory,
      records: [],
      links: [],
      tasks: [],
    }));
    db.activeProjectId = 'PROJECT-1';
  });
  const { run, login, mock } = setup(t, c);
  await login();
  const board = async (id = 5) => (await run('detail', { id })).detail.issues.board;
  const first = await board();
  const second = await board();
  const move = (b, fields = {}) =>
    run('progress', { boardId: b.boardId, number: 1, status: 'done', revision: null, ...fields });
  const count = mock.calls.length;
  for (const fields of [
    { number: 2 },
    { number: 99 },
    { status: 'approved' },
    { boardId: 'unknown' },
    { revision: undefined },
  ])
    assert.ok((await move(first, fields)).error);
  const sql = new DatabaseSync(c.sqlite);
  try {
    sql.exec(
      "CREATE TRIGGER fail_save BEFORE INSERT ON registry BEGIN SELECT RAISE(ABORT,'test'); END",
    );
    assert.ok((await move(first)).error);
    assert.equal(readProjects(c).projects[0].githubIssueProgress, undefined);
    sql.exec('DROP TRIGGER fail_save');
  } finally {
    sql.close();
  }
  const [a, b] = await Promise.all([move(first), move(second, { status: 'in_progress' })]);
  assert.equal(a.progress.status, 'done');
  assert.match(b.error, /別の操作/);
  assert.equal(mock.calls.length, count);
  const change = (id) =>
    updateProjects(c, (db) => {
      db.activeProjectId = id;
    });
  change('PROJECT-2');
  assert.ok((await move(first, { revision: a.progress.revision })).error);
  const next = await board();
  assert.deepEqual(next.progress, {});
  assert.equal((await move(next, { status: 'in_progress' })).progress.status, 'in_progress');
  change('PROJECT-1');
  assert.ok((await move(first, { revision: a.progress.revision })).error);
  const original = mock.fetch;
  mock.fetch = (url, options) =>
    String(url).includes('/repositories?')
      ? Response.json({ repositories: [{ id: 6, full_name: 'team/repo' }] })
      : original(url, options);
  const renamed = await board(6);
  assert.deepEqual(renamed.progress, {});
  await move(renamed, { status: 'in_progress' });
  const restarted = openRegistry(null, aux);
  const [p, q] = readProjects(restarted).projects;
  assert.deepEqual(p.githubIssueProgress[5][1], a.progress);
  assert.equal(p.githubIssueProgress[6][1].status, 'in_progress');
  assert.equal(q.githubIssueProgress[5][1].status, 'in_progress');
  t.mock.timers.reset();
  const { run: fresh, login: reconnect } = setup(t, restarted);
  await reconnect();
  assert.deepEqual((await fresh('detail', { id: 5 })).detail.issues.board.progress[1], a.progress);
  assert.ok(
    (
      await fresh('progress', {
        boardId: first.boardId,
        number: 1,
        status: 'pending',
        revision: a.progress.revision,
      })
    ).error,
  );
});

test('初回は候補のみ、保存 ID・許可・一意の案件 remote が揃えば詳細まで復元', async (t) => {
  const { c, run, mock, login } = setup(t);
  await login();
  const first = await run('suggest');
  assert.equal(first.list.rows[0].id, 5);
  assert.equal(first.detail, undefined);
  assert.equal(readProjects(c).projects[0].githubRepositoryId, undefined);
  await run('link', { projectId: 'PROJECT-1', id: 5, confirmed: true });
  await run('logout');
  await login();
  const restored = await run('suggest');
  assert.equal(restored.automatic, true);
  assert.equal(restored.detail.issues.rows[0].number, 1);
  git(c.root, 'remote', 'add', 'second', 'https://github.com/team/another.git');
  assert.equal((await run('suggest')).detail, undefined);
  git(c.root, 'remote', 'remove', 'second');
  git(c.root, 'remote', 'set-url', 'origin', 'https://github.com/team/another.git');
  assert.equal((await run('suggest')).detail, undefined);
  mock.invalid = true;
  assert.match((await run('suggest')).error, /失効/);
});
