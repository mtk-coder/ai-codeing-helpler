import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handle } from '../../../app/server/tasks.mjs';

const url = new URL('http://localhost/api/tasks?planId=PLAN-a');
const plan = {
  id: 'PLAN-a',
  title: '保存',
  sourceIds: ['DESIGN-a'],
  specIds: ['SPEC-a'],
  steps: [{ id: 'STEP-a', title: '検証', dependsOn: [] }],
};
function seed(db) {
  db.activeProjectId = 'p';
  db.projects.push({
    id: 'p',
    plans: [structuredClone(plan)],
    records: [
      { id: 'SPEC-a', title: '保存条件', specIds: ['SPEC-a'] },
      { id: plan.id, title: plan.title, specIds: [...plan.specIds] },
    ],
    links: [],
    tasks: [{ id: 'other', planId: 'PLAN-b' }],
  });
}

function exercise(c, store, services) {
  const get = () => handle({ c, url, method: 'GET' }, services);
  const post = (action, fields = {}) =>
    handle({ c, url, method: 'POST', body: { planId: plan.id, action, ...fields } }, services);
  store.updateProjects(c, seed);
  const {
    tasks: [{ id: taskId }],
  } = post('generate');
  assert.match(taskId, /^TASK-/);
  assert.throws(() => post('update', { taskId, dependsOn: ['other'] }), /依存先/);
  assert.throws(() => post('create', { projectId: 'missing', title: 'x' }), /プロジェクト/);
  assert.throws(() => post('pause', { taskId, checked: [], remaining: [] }), /作業中/);
  post('update', { taskId, status: 'in_progress' });
  const checkpoint = { checked: ['入力'], remaining: ['出力'] };
  const paused = post('pause', { taskId, ...checkpoint });
  const saved = store.readProjects(c);
  assert.deepEqual(post('pause', { taskId, ...checkpoint }), paused);
  assert.deepEqual(store.readProjects(c), saved);
  for (const changes of [{ checked: [], remaining: [] }, { checked: ['別'] }, { remaining: [] }]) {
    assert.throws(() => post('pause', { taskId, ...checkpoint, ...changes }), /中断記録/);
  }
  assert.deepEqual(store.readProjects(c), saved);
  assert.deepEqual(get().resume[0].checkpoint, checkpoint);
  assert.throws(() => post('update', { taskId, status: 'done' }), /再開/);
  assert.deepEqual(post('resume', { taskId }).resumed, checkpoint);
  assert.deepEqual(get().resume, []);
  post('update', { taskId, status: 'done' });
  const extra = post('create', { title: '手動', dependsOn: [taskId] }).tasks[1];
  post('delete', { taskId: extra.id });
  assert.equal(get().percent, 100);
  const [project] = store.readProjects(c).projects;
  assert.deepEqual(project.plans, [plan]);
  assert.equal(project.tasks[0].id, 'other');
  assert.deepEqual(project.links, [{ fromId: plan.id, toId: taskId, relation: 'hasTask' }]);
  assert.deepEqual(project.records.find((row) => row.id === taskId).specIds, plan.specIds);
  assert.deepEqual(project.records.find((row) => row.id === 'SPEC-a').specIds, ['SPEC-a']);
  assert.ok(!project.records.some((row) => row.id === extra.id));
}

test('タスクAPIは計画と他タスクを保持し、中断内容を再取得できる', () => {
  let db = { projects: [] },
    n = 0;
  const services = {
    readProjects: () => structuredClone(db),
    updateProjects: (_, fn) => {
      const copy = structuredClone(db);
      const result = fn(copy);
      db = copy;
      return result;
    },
    createId: (prefix) => prefix + '-' + ++n,
    upsertRecord: (p, r) => {
      p.records = p.records.filter((row) => row.id !== r.id).concat(r);
    },
    linkRecords: (p, l) => p.links.push(l),
    removeRecord: (p, id) => {
      p.links = p.links.filter((l) => l.toId !== id);
      p.records = p.records.filter((r) => r.id !== id);
    },
  };
  assert.equal(handle({ method: 'GET', url: new URL('http://localhost/api/other') }), undefined);
  exercise({}, services, services);
});

const storage = new URL('../../../app/storage/projects.mjs', import.meta.url);
test('共通ストアのprojects.jsonに保存し再読込する', { skip: !existsSync(storage) }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tasks-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  exercise({ dir, root: dir }, await import(storage));
});
