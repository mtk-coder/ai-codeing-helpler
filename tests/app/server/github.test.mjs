import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { handle } from '../../../app/server/github.mjs';
import { readProjects } from '../../../app/storage/projects.mjs';
import { git } from '../../helpers/review.mjs';
import { fixture, mockGitHub } from '../../helpers/github.mjs';

function setup(t) {
  const c = fixture(t);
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
  return { c, run, mock, login };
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
