import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../../helpers/review.mjs';
import { isolated, serve } from '../../helpers/sqlite.mjs';
import { seed } from '../../helpers/traceability.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';

test('認証・案件と計画・版の照合、手動対応の複数保存と解除、再起動', async (t) => {
  const { repo, aux } = isolated(t, setup);
  const { projectId, other, plan, spec, project, extra, second, c } = seed(repo, aux);
  const foreign = setup(t);
  updateProjects(c, (db) => {
    const doc = {
      id: 'DESIGN-foreign',
      type: 'DESIGN',
      title: '別案件の資料',
      content: '案件外',
      specIds: [],
    };
    db.projects.push({
      id: 'PROJECT-x',
      name: '別案件',
      directory: foreign.repo,
      records: [doc],
      documents: [doc],
      links: [],
    });
  });
  let server = await serve(t, aux);
  const path = '/api/traceability';
  const get = (query = {}) =>
    server.request(path + '?' + new URLSearchParams({ projectId, ...query }));
  const post = (body) => server.request(path, body);
  assert.equal((await fetch(server.url.origin + path)).status, 403);
  assert.equal((await get({ projectId: 'PROJECT-x' })).status, 409);
  assert.equal((await get({ planId: 'PLAN-x' })).status, 409);
  const scoped = await (await get({ planId: plan.id })).json();
  assert.deepEqual(
    scoped.rows.map((r) => r.id),
    [spec.id],
  );
  assert.ok(!JSON.stringify(scoped).includes(project.tasks[1].id));
  const bind = ({ version, selectionRevision, planId }) => ({
    projectId,
    version,
    selectionRevision,
    planId,
    action: 'add',
    specId: other.id,
    targetId: extra.id,
    column: 'basic',
  });
  assert.equal(
    (
      await post({
        ...bind(scoped),
        specId: spec.id,
        column: 'implementation',
        targetId: project.tasks[1].id,
      })
    ).status,
    409,
  );
  const data = await (await get()).json();
  assert.equal(data.rows.length, 2);
  assert.doesNotMatch(JSON.stringify(data), /別案件の資料|案件外/);
  const first = bind(data);
  for (const invalid of [
    { targetId: 'DESIGN-foreign' },
    { column: 'review' },
    { specId: 'SPEC-foreign' },
    { projectId: 'PROJECT-x' },
    { action: 'overwrite' },
  ])
    assert.equal((await post({ ...first, ...invalid })).status, 409);
  const one = await (await post(first)).json();
  assert.equal((await post(first)).status, 409);
  assert.equal((await post({ ...bind(one), targetId: second.id })).status, 200);
  await server.stop();
  server = await serve(t, aux);
  const two = await (await get()).json();
  assert.equal(two.rows[1].cells.basic.items.length, 2);
  const remove = { ...bind(two), action: 'remove' };
  const result = await (await post(remove)).json();
  assert.deepEqual(
    result.rows[1].cells.basic.items.map((i) => i.id),
    [second.id],
  );
  const stored = readProjects(c).projects[0];
  assert.deepEqual(stored.records, project.records);
  assert.deepEqual(stored.links, project.links);
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-x';
  });
  assert.equal((await get()).status, 409);
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
  });
  assert.equal((await get({ selectionRevision: result.selectionRevision })).status, 409);
  assert.equal((await post(bind(result))).status, 409);
  const fresh = await (await get()).json();
  updateProjects(c, (db) => {
    db.projects[0].documents.find((d) => d.id === extra.id).content += '追記';
  });
  assert.equal((await post(bind(fresh))).status, 409);
});
