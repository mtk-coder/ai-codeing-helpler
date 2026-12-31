import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, difference, summary } from '../../../../app/services/review/spec-change.mjs';

test('挿入・削除・重複行・改行コードと長い行の省略', () => {
  assert.deepEqual(
    difference('a\nb\nb\nc', 'a\r\nx\nb\nc').changes.map((c) => [c.side, c.text]),
    [
      ['旧', 'b'],
      ['新', 'x'],
    ],
  );
  assert.equal(difference('a\nb', 'a\r\nb').changes.length, 0);
  assert.ok(difference('a', 'a'.repeat(1000)).partial);
});

test('出典・承認位置・試験の共通仕様と手動対応。削除、他案件、計画不一致は除外', () => {
  const specId = 'SPEC-a',
    specIds = [specId];
  const spec = { id: specId, title: '仕様', type: 'SPEC', content: '入力必須', specIds };
  const design = { id: 'DESIGN-a', type: 'DESIGN', title: '設計', specIds };
  const manual = { id: 'DESIGN-b', type: 'DESIGN', title: '手動' };
  const plan = { id: 'PLAN-a', specIds };
  const change = {
    id: 'CHANGE-a',
    specIds,
    status: 'applied',
    planId: plan.id,
    approvals: [{ changeId: 'CHANGE-a', blocks: [{ file: 'a.js', range: '@@ -1' }] }],
  };
  const testCase = { id: 'TEST-a', changeId: change.id, designId: design.id, specIds };
  const project = {
    id: 'p',
    records: [spec, design, manual, change, testCase, plan],
    documents: [spec, design, manual],
    plans: [plan],
    testCases: [testCase],
    links: [],
    specRevisions: { [specId]: { projectId: 'p', id: specId, content: '任意', revision: 'v' } },
  };
  const run = () => analyze(project, specId);
  assert.deepEqual(
    run().targets.map((t) => t.certainty),
    ['確定', '確定', '確定'],
  );
  assert.match(summary(run()).join(' '), /a.js @@ -1/);
  const link = { specId, column: 'basic', targetId: manual.id, planId: '' };
  for (const patch of [
    { column: 'test' },
    { planId: plan.id },
    { projectId: 'q' },
    { targetId: 'gone' },
  ]) {
    project.traceLinks = [{ ...link, ...patch }];
    assert.equal(run().targets.length, 3);
  }
  project.traceLinks = [link];
  assert.equal(run().targets.find((t) => t.id === manual.id).certainty, '推定');
  manual.deleted = true;
  assert.equal(run().targets.length, 3);
  manual.deleted = false;
  manual.projectId = 'q';
  assert.equal(run().targets.length, 3);
  project.traceLinks = [];
  const task = { id: 'TASK-one', title: '修正', planId: plan.id, specIds };
  project.tasks = [task];
  project.records.push(task);
  project.directory = '/project';
  project.impacts = {
    [task.id]: { id: 'IMPACT-a', root: '/project', direct: [{ file: 'local-only.js' }] },
  };
  assert.match(summary(analyze(project, specId, { local: true })).join(' '), /local-only.js/);
  assert.doesNotMatch(summary(run()).join(' '), /local-only.js/);
  change.approvals = [];
  assert.equal(run().targets.find((t) => t.id === change.id).certainty, '未確認');
  spec.projectId = 'q';
  assert.equal(run(), null);
});
