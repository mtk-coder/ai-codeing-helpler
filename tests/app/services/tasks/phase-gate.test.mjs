import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../../../../app/core/patch.mjs';
import { gateSummary, gateTool, phaseGate } from '../../../../app/services/tasks/phase-gate.mjs';
import { fingerprint } from '../../../../app/services/testing/current.mjs';
import { handle } from '../../../../app/server/tasks.mjs';

function sample() {
  const specIds = ['SPEC-a'];
  const documents = [
    { id: 'SPEC-a', type: 'SPEC', content: '秘密の本文' },
    { id: 'DESIGN-a', type: 'DESIGN', specIds, content: '設計本文' },
  ];
  const plans = [{ id: 'PLAN-a', specIds, sourceIds: ['DESIGN-a'], steps: [{ id: 'STEP-a' }] }];
  const tasks = [
    { id: 'TASK-a', stepId: 'STEP-a', planId: 'PLAN-a', status: 'done', dependsOn: [] },
  ];
  const patch = 'synthetic';
  const change = {
    id: 'CHANGE-a',
    taskId: 'TASK-a',
    specIds,
    status: 'applied',
    patch,
    digest: digest(patch),
    approvals: [{ changeId: 'CHANGE-a', digest: digest(patch) }],
  };
  const table = { id: 'TABLE-a', items: ['secretLog'] };
  const item = { id: 'ITEM-a', text: '入力' };
  const project = {
    id: 'P',
    documents,
    plans,
    tasks,
    records: [change, ...documents, ...tasks, ...plans],
    links: [],
    checklists: [{ id: 'CL-a', items: [item], purpose: 'review' }],
    inspections: [
      {
        id: 'INSPECTION-a',
        targetId: change.id,
        checklistId: 'CL-a',
        targetHash: digest(JSON.stringify(change)),
        purpose: 'review',
        items: [{ ...item, status: 'pass' }],
      },
    ],
    security: {
      tables: [table],
      results: [
        {
          id: 'SEC-a',
          changeId: change.id,
          changeDigest: change.digest,
          specIds,
          table,
          findings: [],
        },
      ],
    },
  };
  project.testCases = [
    {
      id: 'TEST-a',
      changeId: change.id,
      designId: 'DESIGN-a',
      specIds,
      sourceHash: fingerprint(project, change, 'DESIGN-a'),
      runs: [{ id: 'RUN-a', status: 'passed' }],
      status: 'passed',
    },
  ];
  return project;
}
test('全工程の根拠を照合し案件を変更せず、集計に本文と識別子を含めない', () => {
  const project = sample();
  const before = structuredClone(project);
  assert.equal(gateTool(project).status, 'passed');
  assert.doesNotMatch(gateSummary(project), /秘密|TASK-|CHANGE-|RUN-/);
  assert.deepEqual(project, before);
  project.inspections[0].items[0].status = 'fail';
  project.security.results[0].findings.push({});
  project.testCases[0].runs.push({ id: 'RUN-b', status: 'failed' });
  project.testCases[0].status = 'failed';
  assert.equal(gateTool(project).status, 'failed');
  assert.equal(phaseGate(project).filter((p) => p.counts.includes('失敗 1件')).length, 3);
  project.records[0].status = 'proposed';
  project.records[0].patch = 'new';
  project.records[0].digest = digest('new');
  assert.equal(phaseGate(project).filter((p) => p.counts.includes('古い結果 1件')).length, 3);
  assert.match(gateTool(project).details.join(' '), /部分承認/);
});
test('不足、未確認、別案件、設定オフと切替を区別する', () => {
  const project = sample();
  project.testCases[0].runs = [];
  project.inspections[0].projectId = 'other';
  project.tasks[0].dependsOn = ['TASK-z'];
  const result = gateTool(project);
  assert.equal(result.status, 'skipped');
  assert.match(result.details.join(' '), /テスト 未確認/);
  assert.match(result.details.join(' '), /レビュー 不足/);
  assert.doesNotMatch(result.details.join(' '), /INSPECTION-a/);
  assert.match(result.details.join(' '), /先行タスク未完了/);
  const read = () =>
    handle(
      { method: 'GET', url: new URL('http://localhost/api/tasks?phaseGate=1&projectId=P') },
      { readProjects: () => db },
    );
  const db = { projects: [project], activeProjectId: 'P' };
  assert.deepEqual(read().phases, phaseGate(project));
  project.toolSettings = { disabled: ['check_phase_gate'] };
  assert.equal(read().phases, null);
  db.activeProjectId = 'other';
  assert.throws(read, /作業案件/);
});
