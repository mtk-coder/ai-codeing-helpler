import test from 'node:test';
import assert from 'node:assert/strict';
import { repositories, details, reader, device } from '../../../app/integrations/github.mjs';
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
