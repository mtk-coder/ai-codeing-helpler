import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../../../app/server/knowledge.mjs';

test('テスト API の現行判定を更新中の DB で確認し、失効後は追跡可能な失敗履歴だけを採用する', async () => {
  const row = { id: 'TEST-1', status: 'failed', runs: [{ id: 'RUN-1', status: 'failed' }] };
  const project = {
    id: 'P',
    testCases: [row],
    records: [row.id, 'RUN-1', 'RUN-2', 'RUN-3'].map((id) => ({
      id,
      specIds: ['SPEC-a', 'SPEC-b'],
    })),
    links: [],
  };
  const db = { activeProjectId: 'P', projects: [project] };
  let current = { id: row.id, status: 'failed', needsReview: false };
  let visible = true;
  const deps = {
    updateProjects: (_, fn) => fn(db),
    testing({ method, url }, { readProjects }) {
      assert.equal(method, 'GET');
      assert.equal(url.pathname, '/api/testing');
      assert.equal(url.searchParams.get('projectId'), project.id);
      assert.equal(readProjects(), db);
      return { cases: [current] };
    },
    searchView(p) {
      assert.equal(p, project);
      return {
        records: visible
          ? [
              { id: row.id, specIds: ['SPEC-a'] },
              ...['RUN-1', 'RUN-2', 'RUN-3'].map((id) => ({
                id,
                caseId: row.id,
                historical: true,
                specIds: ['SPEC-a'],
              })),
            ]
          : [],
      };
    },
    createId: () => 'KNOWLEDGE-' + project.records.length,
    upsertRecord(p, r) {
      p.records.push(r);
      return r;
    },
    linkRecords(p, l) {
      p.links.push(l);
    },
  };
  const url = new URL('http://localhost/api/knowledge');
  const post = (sourceId) =>
    handle(
      {
        method: 'POST',
        url,
        body: {
          projectId: 'P',
          category: 'test',
          sourceId,
          title: '保存',
          cause: '空白',
          solution: '入力検証',
        },
      },
      deps,
    );
  async function reject(id) {
    const before = structuredClone(db);
    await assert.rejects(post(id), /出典/);
    assert.deepEqual(db, before);
  }
  const entry = await post(row.id);
  assert.equal(entry.sourceId, row.id);
  assert.deepEqual(entry.specIds, ['SPEC-a']);
  current = { id: row.id, status: 'pending', needsReview: true };
  assert.equal(row.status, 'failed');
  await reject(row.id);
  const history = await post('RUN-1');
  assert.deepEqual(history.specIds, ['SPEC-a']);
  assert.deepEqual(project.links.at(-1), {
    fromId: 'RUN-1',
    toId: history.id,
    relation: 'derivedKnowledge',
  });
  current = { id: row.id, status: 'failed' };
  await reject(row.id);
  current = { id: row.id, status: 'failed', needsReview: true };
  await reject(row.id);
  current = { id: row.id, status: 'passed', needsReview: false };
  row.status = 'passed';
  row.runs.push({ id: 'RUN-2', status: 'passed' });
  await reject(row.id);
  assert.equal((await post('RUN-1')).sourceId, 'RUN-1');
  await reject('RUN-2');
  await reject('RUN-3');
  await reject('RUN-unknown');
  visible = false;
  await reject('RUN-1');
});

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
