import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeTasks, progress } from '../../../../app/services/tasks/plan.mjs';

function step(id, ...dependsOn) {
  return { id, title: id, dependsOn };
}
const plan = {
  id: 'PLAN-a',
  specIds: ['SPEC-a'],
  steps: [step('a', 'b'), step('b'), step('c', 'a', 'b')],
};
function change(tasks, action, fields = {}, source = plan) {
  let index = tasks.length;
  return changeTasks(source, tasks, { action, ...fields }, (prefix) => prefix + '-' + ++index);
}

test('工程順と前方参照を保ち、再生成で編集内容とIDを維持する', () => {
  const rows = change([], 'generate');
  assert.deepEqual(
    rows.map((row) => row.stepId),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(
    rows.map((row) => row.dependsOn),
    [['TASK-2'], [], ['TASK-1', 'TASK-2']],
  );
  const edited = change(rows, 'update', { taskId: rows[0].id, title: '変更' });
  assert.deepEqual(change(edited, 'generate'), edited);
  assert.equal(edited[0].title, '変更');
  assert.equal(rows[0].title, 'a');
});

test('計画外・重複・自己依存・間接循環を生成時に拒否する', () => {
  for (const steps of [
    [step('a', 'x')],
    [step('a'), step('a')],
    [step('a', 'a')],
    [step('a', 'b'), step('b', 'c'), step('c', 'a')],
  ])
    assert.throws(() => change([], 'generate', {}, { ...plan, steps }), /依存先|重複|循環/);
});

test('変更で生じる循環や参照切れを拒否し、元のタスクを変えない', () => {
  const rows = change([], 'generate');
  for (const id of ['TASK-3', 'TASK-2', 'outside'])
    assert.throws(
      () => change(rows, 'update', { taskId: 'TASK-2', dependsOn: [id] }),
      /循環|依存先/,
    );
  assert.throws(() => change(rows, 'delete', { taskId: 'TASK-2' }), /依存先/);
  assert.deepEqual(rows[1].dependsOn, []);
});

test('先行作業完了後だけ着手でき、承認待ちを完了に含めない', () => {
  assert.equal(progress([]).percent, 0);
  let rows = change([], 'generate');
  const update = (taskId, status) => change(rows, 'update', { taskId, status });
  assert.throws(() => update('TASK-1', 'in_progress'), /未完了/);
  rows = update('TASK-2', 'done');
  rows = update('TASK-1', 'awaiting_approval');
  assert.throws(() => update('TASK-2', 'pending'), /未完了/);
  assert.throws(() => update('TASK-1', 'unknown'), /無効/);
  const view = progress(rows);
  assert.deepEqual(view.tasks[2].blockedBy, ['TASK-1']);
  assert.equal(view.percent, 33);
  const percent = (done, total) =>
    progress(
      Array.from({ length: total }, (_, i) => ({
        id: String(i),
        status: i < done ? 'done' : 'pending',
        dependsOn: [],
      })),
    ).percent;
  assert.deepEqual([percent(0, 300), percent(1, 300), percent(299, 300), percent(300, 300)], [0, 1, 99, 100]);
  assert.deepEqual(view.counts, { pending: 1, in_progress: 0, awaiting_approval: 1, done: 1 });
});
