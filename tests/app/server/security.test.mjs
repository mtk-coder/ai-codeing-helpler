import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../../../app/server/security.mjs';
import { digest } from '../../../app/core/patch.mjs';

const url = new URL('http://localhost/api/security');
const change = { id: 'CHANGE-1', specIds: ['SPEC-1', 'SPEC-2'], digest: 'a'.repeat(64) };
function setup() {
  const project = { id: 'P', records: [change], links: [] };
  const db = { activeProjectId: 'P', projects: [project, { id: 'Q', records: [], links: [] }] };
  let seq = 0;
  const load = () => ({
    readProjects: () => db,
    updateProjects: (_, fn) => fn(db),
    createId: (prefix) => prefix + '-' + ++seq,
    upsertRecord: (p, r) => p.records.push(r),
    linkRecords: (p, l) => p.links.push(l),
  });
  const get = () => handle({ url, method: 'GET' }, load);
  const post = (body) => handle({ url, method: 'POST', body: { projectId: 'P', ...body } }, load);
  return { db, project, get, post };
}
const create = { action: 'create', name: '認証', items: ['secretLog'] };
const inspect = {
  action: 'inspect',
  changeId: change.id,
  blocks: [
    {
      path: 'src/user.js',
      startLine: 4,
      code: 'saveUser();\nconsole.error({password:"fake-marker-479"});',
    },
  ],
};

test('入力復元用の版は変更案の本文を返さず、同じ ID でも内容変更を区別する', async () => {
  const { get, project } = setup();
  const patch = 'synthetic-fixture';
  const row = { ...change, patch, digest: digest(patch) };
  project.records[0] = row;
  const first = await get();
  assert.match(first.changeVersions[row.id], /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(first), /synthetic-fixture/);
  row.patch += '-edited';
  assert.deepEqual((await get()).changeVersions, {});
  row.digest = digest(row.patch);
  assert.notEqual((await get()).changeVersions[row.id], first.changeVersions[row.id]);
  row.status = 'superseded';
  assert.deepEqual((await get()).changeVersions, {});
});

test('表示後に同一 ID の変更案が変わると履歴・関連を変更せず最新の版だけ保存する', async () => {
  const { get, post, project } = setup();
  const { id: tableId } = await post(create);
  const version = (await get()).changeVersions[change.id];
  await post({ ...inspect, tableId, expectedChangeVersion: version });
  project.records[0] = { ...change, digest: 'b'.repeat(64) };
  const before = structuredClone(project);
  for (const expectedChangeVersion of [version, null, '', false]) {
    await assert.rejects(post({ ...inspect, tableId, expectedChangeVersion }), /版が一致しません/);
    assert.deepEqual(project, before);
  }
  const updated = (await get()).changeVersions[change.id];
  const result = await post({ ...inspect, tableId, expectedChangeVersion: updated });
  assert.equal(result.changeDigest, project.records[0].digest);
  assert.equal(project.security.results.length, 2);
  assert.doesNotMatch(JSON.stringify(project), /expectedChangeVersion|fake-marker|saveUser/);
});

test('同じ表の項目が変わったら検査履歴と関連を変更せず、再確認後だけ保存する', async () => {
  const { post, project } = setup();
  const { id: tableId, items } = await post(create);
  await post({ ...inspect, tableId, expectedItems: items });
  const changed = await post({ action: 'update', tableId, name: '認証', items: ['permission'] });
  const before = structuredClone(project);
  for (const expectedItems of [items, null, 'permission', [], ['permission', 'permission']]) {
    await assert.rejects(post({ ...inspect, tableId, expectedItems }), /確認項目が変更/);
    assert.deepEqual(project, before);
  }
  const result = await post({ ...inspect, tableId, expectedItems: changed.items });
  assert.equal(result.findings[0].item, 'permission');
  assert.equal(project.security.results.length, 2);
  assert.doesNotMatch(JSON.stringify(project), /fake-marker|console.error|saveUser/);
});

test('対象外のパスとメソッドでは保存先に触れない', async () => {
  assert.equal(await handle({ url, method: 'DELETE' }), undefined);
  assert.equal(await handle({ url: new URL('/', url), method: 'POST' }), undefined);
});

test('観点表を選んで検出し、編集・削除後も実行時の観点と仕様・変更案への関連を保持する', async () => {
  const { get, post, db, project } = setup();
  assert.deepEqual((await get()).tables, []);
  const { id: tableId } = await post(create);
  const first = await post({ ...inspect, tableId, extra: 'fake-marker-479' });
  assert.deepEqual(
    first.findings.map((f) => f.line),
    [5],
  );
  assert.deepEqual(first.specIds, change.specIds);
  assert.equal(first.changeDigest, change.digest);
  assert.equal((await get()).results[0].needsRecheck, false);
  project.records[0] = { ...change, digest: 'b'.repeat(64) };
  assert.equal((await get()).results[0].needsRecheck, true);
  assert.equal(project.records[1].id, first.id);
  assert.deepEqual(project.links, [{ fromId: change.id, toId: first.id, relation: 'security' }]);
  await post({ action: 'update', name: '権限', items: ['permission'], tableId });
  assert.equal((await get()).results[0].needsRecheck, true);
  const second = await post({ ...inspect, tableId });
  assert.deepEqual(
    second.findings.map((f) => f.line),
    [4],
  );
  assert.notEqual(first.id, second.id);
  await post({ action: 'delete', tableId });
  const state = await get();
  assert.deepEqual(state.tables, []);
  assert.ok(state.results.every((r) => r.needsRecheck));
  assert.deepEqual(
    state.results.map((r) => r.table.items),
    [['secretLog'], ['permission']],
  );
  assert.doesNotMatch(
    JSON.stringify([db, state, first, second]),
    /fake-marker|console.error|saveUser/,
  );
  db.activeProjectId = 'Q';
  assert.deepEqual((await get()).results, []);
  await assert.rejects(post(create), /プロジェクト/);
});

test('同じ差分を再提案しても旧案の履歴だけを再確認対象とし、新規検査を拒否する', async () => {
  const { get, post, project } = setup();
  const { id: tableId } = await post(create);
  const original = { ...change, status: 'proposed' };
  project.records[0] = original;
  const first = await post({ ...inspect, tableId });
  assert.deepEqual((await get()).results, [{ ...first, needsRecheck: false }]);

  const current = { ...original, id: 'CHANGE-2' };
  original.status = 'superseded';
  project.records.push(current);
  const before = structuredClone(project);
  await assert.rejects(post({ ...inspect, tableId }), /再提案/);
  assert.deepEqual(project, before);

  const second = await post({ ...inspect, tableId, changeId: current.id });
  assert.equal(second.changeId, current.id);
  assert.deepEqual(second.findings, first.findings);
  assert.deepEqual((await get()).results, [
    { ...first, needsRecheck: true },
    { ...second, needsRecheck: false },
  ]);
});

test('無効な入力には元の値を含めず、未実施と候補ゼロを区別する', async () => {
  const { post, get } = setup();
  const { id: tableId } = await post(create);
  for (const body of [
    { ...create, items: ['constructor'] },
    { ...create, items: ['secretLog', 'secretLog'] },
    { ...inspect, tableId: 'bad' },
    { ...inspect, tableId, changeId: 'CHANGE-2' },
    { ...inspect, tableId, blocks: [{ code: 'fake-marker-479' }] },
  ]) {
    await assert.rejects(post(body), (e) => !e.message.includes('fake-marker'));
  }
  assert.deepEqual((await get()).results, []);
  await post({
    ...inspect,
    tableId,
    blocks: [{ ...inspect.blocks[0], code: 'console.info("ok");' }],
  });
  assert.deepEqual((await get()).results[0].findings, []);
});
