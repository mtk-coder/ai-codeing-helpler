import test from 'node:test';
import assert from 'node:assert/strict';
import {
  repositories,
  details,
  reader,
  device,
  history,
  historyFailure,
  expired,
  GitHubError,
} from '../../../app/integrations/github.mjs';
test('複数インストール・APIページをまたいで検索', async () => {
  const get = async (path) => {
    if (path.startsWith('/user/installations?')) return { installations: [{ id: 1 }, { id: 2 }] };
    if (path.includes('/1/')) return { repositories: [{ id: 777, full_name: 'person/data' }] };
    const offset = path.endsWith('page=1') ? 0 : 100;
    return {
      repositories: Array.from({ length: offset ? 1 : 100 }, (_, i) => ({
        id: offset + i + 1,
        full_name: 'org/data' + (offset + i),
      })),
    };
  };
  assert.ok((await repositories(get, { query: 'DATA' })).next);
  assert.deepEqual(
    (await repositories(get, { query: 'ORG/', page: 11 })).rows.map((r) => r.id),
    [101],
  );
});
test('権限・制限と0件、Actions未実行を区別', async () => {
  const get = reader(
    async (path, options) => {
      assert.equal(options.redirect, 'error');
      if (path.includes('/pulls')) return new Response('secret', { status: 429 });
      if (path.includes('/actions')) return Response.json({ workflow_runs: [] });
      return Response.json([]);
    },
    'fake',
    () => {},
  );
  const repo = {
    id: 1,
    name: 'team/repo',
    branch: 'topic/a',
    permissions: { actions: 'read', pull_requests: 'read' },
  };
  const d = await details(get, repo);
  assert.match(d.issues.error, /権限/);
  assert.match(d.pulls.error, /制限/);
  assert.equal(d.ci.result, '未実行');
  repo.permissions.issues = 'read';
  assert.deepEqual((await details(get, repo)).issues.rows, []);
  assert.equal(
    (
      await details(async () => {
        throw Error('secret');
      }, repo)
    ).ci.error,
    '未取得',
  );
});
test('デバイスコードは固定ホストのPOST本文に限定', async () => {
  await device(
    async (url, options) => {
      assert.equal(url, 'https://github.com/login/oauth/access_token');
      assert.equal(options.redirect, 'error');
      assert.equal(options.body.get('device_code'), 'fake-device');
      return Response.json({});
    },
    'fake',
    'fake-device',
  );
});

const repo = { name: 'team/repo' };
const root = 'a'.repeat(40);
const topic = 'b'.repeat(40);
const merge = 'c'.repeat(40);
const branch = (name, sha) => ({ name, commit: { sha } });
const commit = (sha, ...parents) => ({
  sha,
  parents: parents.map((sha) => ({ sha })),
  author: 'hidden',
  commit: {
    message: '件名\n\nhidden-body',
    author: { name: 'hidden' },
    committer: { name: 'hidden', date: '2026-01-02T03:04:05Z' },
  },
});
const shown = { subject: '件名', date: '2026-01-02T03:04:05Z' };

test('各先端SHAを起点にマージの全親を保持し、同一先端と共通祖先を重複させない', async () => {
  const calls = [];
  const result = await history(async (path) => {
    calls.push(path);
    if (path.includes('/branches'))
      return [branch('main', merge), branch('topic/a', topic), branch('alias', topic)];
    if (path.includes(merge))
      return [commit(merge, root, topic), commit(topic, root), commit(root)];
    return [commit(topic, root), commit(root)];
  }, repo);
  assert.deepEqual(calls, [
    '/repos/team/repo/branches?per_page=31',
    ...[merge, topic].map((sha) => '/repos/team/repo/commits?sha=' + sha + '&per_page=100'),
  ]);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.commits, [
    { sha: merge, parents: [root, topic], ...shown },
    { sha: topic, parents: [root], ...shown },
    { sha: root, parents: [], ...shown },
  ]);
});

test('空、範囲外の親、ブランチ上限と不正な応答を区別する', async () => {
  assert.equal((await history(async () => [], repo)).status, 'empty');
  const get = (rows) => async (path) => (path.includes('/branches') ? rows : [commit(topic, root)]);
  const data = await history(get([branch('a', topic)]), repo);
  assert.equal(data.status, 'partial');
  assert.equal(data.reason, 'truncated');
  assert.deepEqual(data.commits, [{ sha: topic, parents: [root], ...shown }]);
  assert.equal(data.moreBranches, false);
  const many = await history(
    async (path) =>
      path.includes('/branches')
        ? Array.from({ length: 31 }, (_, i) => branch('a' + i, root))
        : [commit(root)],
    repo,
  );
  assert.equal(many.branches.length, 30);
  assert.equal(many.truncated, true);
  assert.equal(many.moreBranches, true);
  await assert.rejects(history(get([branch('bad', '../other')]), repo), /未取得/);
  const malformed = await history(
    async (path) => (path.includes('/branches') ? [branch('main', root)] : [{ sha: root }]),
    repo,
  );
  assert.equal(malformed.reason, 'unavailable');
  assert.deepEqual(malformed.commits, []);
});

test('既定ブランチが一覧の上限に入らないときは、本数を増やさず1回の要求で加える', async () => {
  const target = { ...repo, branch: 'topic/main' };
  const rows = Array.from({ length: 31 }, (_, i) => branch('a' + i, root));
  const read = async (list, single) => {
    const calls = [];
    const data = await history(async (path) => {
      calls.push(path);
      if (path.includes('/branches?')) return list;
      if (path.includes('/branches/')) return single();
      return path.includes(topic) ? [commit(topic, root)] : [commit(root)];
    }, target);
    return { data, calls };
  };
  const { data, calls } = await read(rows, () => branch('topic/main', topic));
  assert.equal(data.branches.length, 30);
  assert.deepEqual(data.branches.at(-1), { name: 'topic/main', sha: topic });
  assert.equal(data.moreBranches, true);
  assert.equal(calls[1], '/repos/team/repo/branches/topic%2Fmain');
  assert.equal(calls.length, 4);
  // 一覧に全件あるとき、既に含まれるときは要求しない。
  for (const list of [rows.slice(0, 30), [branch('topic/main', topic), ...rows.slice(1)]]) {
    const { calls } = await read(list, () => branch('topic/main', topic));
    assert.equal(calls.filter((path) => path.includes('/branches/')).length, 0);
  }
  const lost = await read(rows, () => Promise.reject(new Error('hidden')));
  assert.equal(lost.data.branches.at(-1).name, 'a29');
  await assert.rejects(
    read(rows, () => Promise.reject(new GitHubError(expired))),
    { message: expired },
  );
});

test('一部取得のエラーを秘匿し、401は履歴ごと破棄する', async () => {
  for (const [code, reason] of [
    [403, 'forbidden'],
    [429, 'limited'],
    [500, 'unavailable'],
    [401, 'disconnected'],
  ]) {
    const get = reader(
      async (url) => {
        if (url.includes('/branches'))
          return Response.json([branch('main', root), branch('other', topic)]);
        if (url.includes(root)) return Response.json([commit(root)]);
        return new Response('hidden', { status: code });
      },
      'fake',
      () => {},
    );
    if (code === 401) {
      await assert.rejects(history(get, repo), { message: expired });
      continue;
    }
    const data = await history(get, repo);
    assert.equal(data.reason, reason);
    assert.equal(data.status, 'partial');
    assert.deepEqual(data.commits, [{ sha: root, parents: [], ...shown }]);
    assert.ok(!JSON.stringify(data).includes('hidden'));
  }
});

test('許可の再照合も含めて100回で停止する', async () => {
  let calls = 0;
  const get = reader(
    async () => {
      calls++;
      return Response.json([]);
    },
    'fake',
    () => {},
  );
  for (let i = 0; i < 100; i++) await get('/user');
  await assert.rejects(
    repositories(get, { id: 5 }),
    (error) => historyFailure(error) === 'limited',
  );
  assert.equal(calls, 100);
});

test('最小権限で最新の提出済みレビューを取得し、失効時は詳細を破棄', async () => {
  const target = { ...repo, permissions: { issues: 'read', pull_requests: 'read' } };
  const calls = [];
  let status = 403;
  const get = reader(
    async (url) => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (path.endsWith('/issues')) return Response.json([]);
      if (path.endsWith('/pulls'))
        return Response.json([1, 2, 3].map((number) => ({ number, title: 'PR' })));
      if (path.endsWith('/1/reviews'))
        return Response.json([{ state: 'APPROVED' }, { state: 'PENDING' }]);
      if (path.endsWith('/2/reviews')) return Response.json([]);
      return new Response('hidden', { status });
    },
    'fake',
    () => {},
  );
  const d = await details(get, target);
  assert.deepEqual(
    d.pulls.rows.map((r) => r.latestReview),
    ['承認', '提出なし', '権限不足または対象なし'],
  );
  assert.equal(calls.length, 5);
  assert.ok(calls.every((p) => /^\/repos\/team\/repo\/(issues|pulls(\/\d+\/reviews)?)$/.test(p)));
  status = 401;
  await assert.rejects(details(get, target), { message: expired });
});
