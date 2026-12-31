import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestNextTask } from '../../../../app/services/review/next-task.mjs';

test('完了した同一計画の先行作業だけを根拠にし、中断・提案・承認待ち・不明を除外', () => {
  const task = { id: 'A', planId: 'P', status: 'pending', dependsOn: [] };
  const project = { records: [], plans: [{ id: 'P' }, { id: 'Q' }], tasks: [task] };
  for (const extra of [
    { checkpoint: {} },
    { status: 'done' },
    { status: 'awaiting_approval' },
    { status: undefined },
    { dependsOn: undefined },
    { dependsOn: ['missing'] },
    { planId: 'missing' },
  ])
    assert.equal(suggestNextTask({ ...project, tasks: [{ ...task, ...extra }] }), null);
  const prior = { ...task, id: 'B', status: 'done' };
  const active = { ...task, id: 'C', status: 'in_progress', dependsOn: ['B'] };
  project.tasks.push(active, prior);
  const copy = structuredClone(project);
  assert.deepEqual(suggestNextTask(project), {
    taskId: 'C',
    planId: 'P',
    reason: '作業中のため継続を優先・先行1件はすべて完了',
  });
  assert.deepEqual(project, copy);
  prior.planId = 'Q';
  assert.equal(suggestNextTask(project).taskId, 'A');
  prior.planId = 'P';
  prior.status = 'awaiting_approval';
  assert.equal(suggestNextTask(project).taskId, 'A');
  project.records.push({ id: 'CHANGE-a', taskId: 'A', status: 'proposed' });
  assert.equal(suggestNextTask(project), null);
  project.id = 'PROJECT-a';
  project.records[0].projectId = 'PROJECT-b';
  assert.equal(suggestNextTask(project).taskId, 'A');
  project.plans[0].projectId = 'PROJECT-b';
  assert.equal(suggestNextTask(project), null);
  delete project.plans[0].projectId;
  task.projectId = 'PROJECT-b';
  assert.equal(suggestNextTask(project), null);
});
