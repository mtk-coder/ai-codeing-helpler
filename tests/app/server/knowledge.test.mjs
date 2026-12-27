import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../../../app/server/knowledge.mjs';

test('登録と検索を選択中のプロジェクトに限定し、切り替え後の古いリクエストを拒否', async () => {
  const project = { id: 'A', records: [] };
  const db = { activeProjectId: 'A', projects: [project, { id: 'B', records: [] }] };
  const deps = {
    readProjects: () => db,
    updateProjects: (c, fn) => fn(db),
    createId: () => 'K',
    upsertRecord(p, r) {
      p.records.push(r);
      return r;
    },
  };
  const url = new URL('http://localhost/api/knowledge');
  const body = {
    projectId: 'A',
    category: 'bug',
    title: '保存できない',
    cause: '権限',
    solution: '権限の確認',
  };
  const post = () => handle({ method: 'POST', url, body }, deps);
  const get = () => handle({ method: 'GET', url }, deps);
  const entry = await post();
  url.search = '?projectId=A&q=保存';
  assert.deepEqual((await get()).entries, [entry]);
  db.activeProjectId = 'B';
  await assert.rejects(post(), /プロジェクト/);
  await assert.rejects(get(), /プロジェクト/);
  url.search = '';
  assert.deepEqual((await get()).entries, []);
  url.pathname = '/api/other';
  assert.equal(await get(), undefined);
});
