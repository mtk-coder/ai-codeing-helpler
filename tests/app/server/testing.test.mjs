import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { handle, runLocal } from '../../../app/server/testing.mjs';

const projectId = 'PROJECT-' + randomUUID(),
  changeId = 'CHANGE-' + randomUUID(),
  designId = 'DESIGN-' + randomUUID(),
  checklistId = 'CHECKLIST-' + randomUUID(),
  itemId = 'ITEM-' + randomUUID(),
  specId = 'SPEC-' + randomUUID(),
  otherId = 'SPEC-' + randomUUID();
const body = { projectId, changeId, designId, selectedItems: [{ checklistId, itemId }] };
const scenarios = [
  {
    itemId,
    title: '空欄',
    precondition: 'ログイン済み',
    steps: ['保存'],
    input: '',
    expected: 0,
    kinds: ['unit', 'integration', 'regression'],
  },
];

function fixture(c = {}, api) {
  const project = {
    id: projectId,
    records: [
      { id: changeId, title: '変更案', specIds: [specId, otherId] },
      { id: designId, title: '設計', specIds: [specId] },
      { id: checklistId, title: '観点表', specIds: [] },
      ...[specId, otherId].map((id) => ({ id, title: id, specIds: [id] })),
    ],
    links: [],
    documents: [{ id: designId, content: JSON.stringify({ scenarios }) }],
    checklists: [{ id: checklistId, purpose: 'test', items: [{ id: itemId, text: '保存回数' }] }],
  };
  const db = { projects: [project], activeProjectId: projectId };
  const services = api
    ? undefined
    : {
        readProjects: () => db,
        updateProjects: (_, fn) => fn(db),
        createId: (prefix) => prefix + '-' + randomUUID(),
        upsertRecord: (p, r) => p.records.push(r),
        linkRecords: (p, l) => p.links.push(l),
      };
  api?.updateProjects(c, (data) => Object.assign(data, db));
  function request(path = '', data) {
    const url = new URL('/api/testing' + path, 'http://localhost');
    url.searchParams.set('projectId', projectId);
    return handle({ c, method: data ? 'POST' : 'GET', url, body: data }, services);
  }
  return { request, project, services };
}

test('生成版とローカル実行は省略可能な第2引数を渡さない', async () => {
  const { request, services } = fixture();
  const row = request('/generate', {
    ...body,
    scenarios: [{ ...scenarios[0], input: 1, expected: 1 }],
  }).cases[0];
  const add = (n, delta = 0) => n + delta;
  const { default: verify } = await import(
    'data:text/javascript;base64,' + Buffer.from(row.source).toString('base64')
  );
  assert.equal(await verify(add), 1);
  const run = await runLocal({}, { projectId, caseId: row.id }, add, services);
  assert.equal(run.status, 'passed');
  assert.equal(run.actual, 1);
});

test('共通仕様のない組は直接の関連が必要で、片側の仕様には結果を付けない', () => {
  const { request, project } = fixture();
  project.records[0].specIds = [otherId];
  project.links.push({ fromId: designId, toId: checklistId, relation: 'uses' });
  assert.throws(() => request('/generate', body), /直接の関連/);
  assert.deepEqual(request().cases, []);
  project.links.push({ fromId: changeId, toId: designId, relation: 'basedOn' });
  assert.throws(() => request('/generate', { ...body, specIds: [otherId] }), /共通仕様/);
  const row = request('/generate', body).cases[0];
  const run = request('/record', { projectId, caseId: row.id, actual: 0 });
  assert.equal(run.status, 'passed');
  for (const id of [row.id, run.id])
    assert.deepEqual(project.records.find((r) => r.id === id).specIds, []);
  for (const id of [specId, otherId]) assert.deepEqual(request('?specId=' + id).cases, []);
  project.links = project.links.filter((l) => l.relation !== 'basedOn' || l.fromId !== changeId);
  assert.equal(request().cases[0].needsReview, true);
});

test('複数の共通仕様から検証対象だけを指定できる', () => {
  const { request, project } = fixture();
  project.records[1].specIds.push(otherId);
  const row = request('/generate', { ...body, specIds: [specId] }).cases[0];
  assert.deepEqual(row.specIds, [specId]);
  assert.deepEqual(request('?specId=' + otherId).cases, []);
});

test('アクティブなプロジェクトと表・項目の組を検証する', () => {
  const { request, project } = fixture();
  assert.equal(request('/other'), undefined);
  for (const selectedItems of [
    undefined,
    [],
    [{}],
    [{ itemId }],
    [{ checklistId }],
    [{ checklistId, itemId: 'bad' }],
    [{ checklistId: 'bad', itemId }],
    [...body.selectedItems, ...body.selectedItems],
  ]) {
    assert.throws(() => request('/generate', { ...body, selectedItems }));
  }
  for (const id of [undefined, 'other'])
    assert.throws(() => request('/generate', { ...body, projectId: id }));
  for (const patch of [{ purpose: 'review' }, { purpose: 'test', deleted: true }]) {
    Object.assign(project.checklists[0], patch);
    assert.throws(() => request('/generate', body), /所属/);
  }
  assert.deepEqual(request().cases, []);
});

test('実行中の変更を検出し、過去の結果を残して再確認を求める', async () => {
  const { request, project, services } = fixture();
  const caseId = request('/generate', { ...body, scenarios }).cases[0].id;
  const args = { projectId, caseId };
  request('/record', { ...args, actual: 0 });
  await assert.rejects(
    runLocal(
      {},
      args,
      () => {
        project.records[0].patch = '変更';
        return 0;
      },
      services,
    ),
    /再生成/,
  );
  const row = request().cases[0];
  assert.equal(row.needsReview, true);
  assert.equal(row.status, 'pending');
  assert.equal(row.runs.length, 1);
  assert.throws(() => request('/record', { ...args, actual: 1 }), /再生成/);
  assert.deepEqual(request('?specId=other').cases, []);
  project.records[0].status = 'superseded';
  assert.throws(() => request('/generate', body));
});

async function workflow(c, api) {
  const { request, services } = fixture(c, api);
  const rows = request('/generate', body).cases;
  assert.equal(rows.length, 3);
  const args = { projectId, caseId: rows[0].id };
  const failure = request('/record', { ...args, actual: 1 });
  assert.deepEqual(failure.diff, [{ path: [], expected: 0, actual: 1 }]);
  assert.ok(failure.cause && failure.suggestion);
  const success = await runLocal(
    c,
    { projectId, caseId: rows[1].id },
    (input) => (input ? 1 : 0),
    services,
  );
  const cases = request('?specId=' + specId).cases;
  assert.deepEqual(
    cases.map((row) => row.status),
    ['failed', 'passed', 'pending'],
  );
  assert.deepEqual(cases[1].runs, [success]);
  assert.deepEqual(request('?specId=' + otherId).cases, []);
  if (api) {
    const p = api.readProjects(c).projects[0];
    const ids = api.related(p, success.id).records.map((r) => r.id);
    for (const id of [changeId, designId, checklistId, rows[1].id]) assert.ok(ids.includes(id));
    assert.ok(
      !api.related(p, otherId).records.some((r) => [success.id, rows[1].id].includes(r.id)),
    );
    api.updateProjects(c, (db) => {
      db.projects[0].records.find((r) => r.id === changeId).status = 'superseded';
    });
    const latest = api.readProjects(c).projects[0];
    for (const id of [specId, changeId, success.id]) {
      const entry = api.related(latest, id).records.find((r) => r.id === success.id);
      assert.equal(entry.historical, true);
      assert.equal(entry.caseId, rows[1].id);
      assert.doesNotMatch(entry.title, /passed/);
      assert.equal(entry.status, undefined);
    }
    const invalid = request('?specId=' + specId).cases[1];
    assert.equal(invalid.status, 'pending');
    assert.equal(invalid.needsReview, true);
    assert.deepEqual(invalid.runs, [success]);
  }
}

test('設計資料から生成し、手動と自動の結果を仕様で検索する', () => workflow({}));

const storage = new URL('../../../app/storage/projects.mjs', import.meta.url);
test('共通基盤での保存・再読込と双方向検索', { skip: !existsSync(storage) }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'testing-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  await workflow(
    { dir, root: dir, file: join(dir, 'state.json') },
    { ...(await import(storage)), ...(await import('../../../app/core/trace.mjs')) },
  );
});
