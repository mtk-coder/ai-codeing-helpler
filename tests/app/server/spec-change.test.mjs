import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewWorkspace } from '../../helpers/review-browser.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';

test('実HTTPで旧版、選択確認、版・案件・設定・対象照合、再送と無関係な履歴の維持', async (t) => {
  const { repo, launch, registry } = reviewWorkspace(t);
  const { request } = await launch();
  async function post(path, data, status = 200) {
    const r = await request('/api/' + path, data);
    const json = await r.json();
    assert.equal(r.status, status, json.error);
    return json;
  }
  const { activeProjectId: projectId } = await post('projects', {
    action: 'create',
    directory: repo,
    name: '合成',
  });
  const spec = await post('design', {
    projectId,
    action: 'create',
    type: 'SPEC',
    title: '受付',
    content: '入力\n空欄を許可',
  });
  const input = { projectId, specId: spec.id };
  const run = (action, data = {}, status) =>
    post('spec-change', { ...input, action, ...data }, status);
  await run('analyze', {}, 409);
  const design = await post('design', {
    projectId,
    action: 'create',
    type: 'DESIGN',
    title: '登録',
    content: '入力欄',
    sourceIds: [spec.id],
  });
  await post('design', { projectId, action: 'update', id: spec.id, content: '入力\n空欄を拒否' });
  const revision = (await run('analyze')).revision;
  await post('design', { projectId, action: 'update', id: spec.id, title: '変更後の受付' });
  for (const newline of ['\r\n', '\r', '\n']) {
    await post('design', {
      projectId,
      action: 'update',
      id: spec.id,
      content: '入力' + newline + '空欄を拒否',
    });
    assert.equal((await run('analyze')).revision, revision);
  }
  const alter = (fn) => updateProjects(registry, (db) => fn(db.projects[0], db));
  const unrelated = { id: 'CHANGE-z', title: '無関係', approvals: [{ id: 'ok' }], specIds: [] };
  const otherTest = {
    id: 'TEST-z',
    title: '別件',
    status: 'passed',
    specIds: [],
    changeId: unrelated.id,
    designId: 'DESIGN-z',
  };
  alter((p) => {
    p.records.push(unrelated, otherTest, { id: 'DESIGN-z', title: '別件' });
    p.testCases = [otherTest];
  });
  const before = readProjects(registry);
  const { version, selectionRevision, plans, changes } = await run('analyze');
  assert.deepEqual(
    changes.map((c) => c.text),
    ['空欄を許可', '空欄を拒否'],
  );
  assert.deepEqual(readProjects(registry), before);
  const data = { version, selectionRevision, planId: plans[0].id, targetIds: [design.id] };
  for (const override of [
    { targetIds: [] },
    { targetIds: [design.id, design.id] },
    { targetIds: ['TEST-z'] },
    { planId: 'PLAN-x' },
    { projectId: 'other' },
    { selectionRevision: 0 },
    { version: 'old' },
  ])
    await run('preview', { ...data, ...override }, 409);
  const { confirmation } = await run('preview', data);
  const approved = { ...data, confirmation, approved: true };
  await run('create', { ...approved, approved: false }, 409);
  await run('create', { ...approved, confirmation: 'fake' }, 409);
  assert.deepEqual(readProjects(registry), before);
  const { created } = await run('create', approved);
  assert.equal(created.length, 1);
  await run('create', approved, 409);
  const after = readProjects(registry).projects[0];
  assert.deepEqual(
    after.records.find((r) => r.id === unrelated.id),
    unrelated,
  );
  assert.deepEqual(after.testCases, [otherTest]);
  assert.equal(after.tasks.find((t) => t.id === created[0]).status, 'pending');
  assert.equal((await run('analyze')).targets[0].existing, created[0]);
  await post('design', { projectId, action: 'update', id: spec.id, content: '空欄を警告' });
  async function prepare() {
    const analysis = await run('analyze');
    const next = {
      ...data,
      version: analysis.version,
      selectionRevision: analysis.selectionRevision,
    };
    return { ...next, approved: true, confirmation: (await run('preview', next)).confirmation };
  }
  let pending = await prepare();
  await post('design', { projectId, action: 'update', id: design.id, content: '対象変更' });
  await run('create', pending, 409);
  pending = await prepare();
  alter((p, db) => {
    db.activeProjectId = null;
  });
  await run('create', pending, 409);
  alter((p, db) => {
    db.activeProjectId = p.id;
  });
  await run('create', pending, 409);
  pending = await prepare();
  const changeSettings = async (disabled) => {
    const path = 'implementation/tools';
    const { revision, selectionRevision } = await post(path);
    await post(path, { projectId, revision, selectionRevision, disabled });
  };
  await changeSettings(['analyze_spec_change']);
  await run('analyze', {}, 409);
  await run('create', pending, 409);
  await changeSettings([]);
  await run('create', pending, 409);
  pending = await prepare();
  await changeSettings(['search_design']);
  await run('analyze', {}, 409);
  await run('create', pending, 409);
  await changeSettings([]);
  await run('create', pending, 409);
  pending = await prepare();
  await post('design', { projectId, action: 'update', id: spec.id, content: '空欄を禁止' });
  await run('create', pending, 409);
  assert.equal(readProjects(registry).projects[0].tasks.filter((t) => t.specChange).length, 1);
});
