import test from 'node:test';
import assert from 'node:assert/strict';
import { matrix, traceSummary } from '../../../../app/services/review/traceability.mjs';
import { digest } from '../../../../app/core/patch.mjs';
import { handle } from '../../../../app/server/testing.mjs';
import { applyInspection } from '../../../../app/services/inspection/checklists.mjs';
import * as trace from '../../../../app/core/trace.mjs';
import { setup } from '../../../helpers/review.mjs';
import { seed } from '../../../helpers/traceability.mjs';

test('変更単位で判定し、承認・検証範囲・履歴を混同しない', (t) => {
  const { repo, aux } = setup(t);
  const { project: p, projectId, plan, spec, design, other } = seed(repo, aux);
  const task = p.tasks[0];
  const cells = () => matrix(p, plan.id).rows[0].cells;
  assert.equal(cells().implementation.state, '未実施');
  assert.equal(cells().test.state, '未紐付け');
  assert.equal(traceSummary(p, task.id).status, 'failed');
  const change = trace.upsertRecord(p, {
    id: 'CHANGE-1',
    title: '在庫',
    taskId: task.id,
    planId: plan.id,
    specIds: [spec.id],
    patch: 'diff',
    digest: digest('diff'),
    status: 'proposed',
    approvals: [],
    blocks: [{ file: 'stock.js' }],
  });
  change.approvals.push({
    changeId: change.id,
    blocks: [{ file: 'stock.js' }],
    digest: change.digest,
  });
  assert.equal(cells().implementation.state, '部分');
  change.status = 'applied';
  assert.equal(cells().implementation.state, '反映済み');
  const table = {
    id: 'CHECK-1',
    title: '試験',
    purpose: 'test',
    items: [{ id: 'ITEM-1', text: '照合' }],
  };
  const review = {
    id: 'CHECK-2',
    title: '確認',
    purpose: 'review',
    items: [
      { id: 'ITEM-2', text: '在庫' },
      { id: 'ITEM-3', text: '状態' },
    ],
  };
  p.checklists = [table, review];
  for (const r of p.checklists) trace.upsertRecord(p, r);
  const db = { activeProjectId: projectId, projects: [p] };
  const request = (path, body) =>
    handle(
      {
        method: 'POST',
        url: new URL('http://localhost/api/testing/' + path),
        body: { projectId, ...body },
      },
      { ...trace, updateProjects: (_, fn) => fn(db) },
    );
  const row = request('generate', {
    changeId: change.id,
    designId: design.id,
    selectedItems: [{ checklistId: table.id, itemId: 'ITEM-1' }],
    scenarios: [
      {
        itemId: 'ITEM-1',
        title: '注文',
        precondition: '在庫あり',
        steps: ['保存'],
        input: 1,
        expected: 2,
        kinds: ['unit'],
      },
    ],
  }).cases[0];
  assert.equal(cells().test.state, '未実施');
  request('record', { caseId: row.id, actual: 0 });
  assert.equal(cells().test.state, '失敗');
  request('record', { caseId: row.id, actual: 2 });
  assert.equal(cells().test.state, '合格');
  const run = applyInspection(
    p,
    {
      action: 'select',
      purpose: 'review',
      checklistId: review.id,
      targetId: change.id,
      targetHash: digest(JSON.stringify(change)),
    },
    trace,
  );
  const record = (itemId, status) =>
    applyInspection(
      p,
      {
        action: 'record',
        inspectionId: run.id,
        itemId,
        status,
        location: 'stock.js',
        reason: '照合',
      },
      trace,
    );
  assert.equal(cells().review.state, '未実施');
  record('ITEM-2', 'pass');
  assert.equal(cells().review.state, '部分');
  record('ITEM-3', 'fail');
  assert.equal(cells().review.state, '失敗');
  record('ITEM-3', 'pass');
  assert.equal(cells().review.state, '合格');
  assert.equal(traceSummary(p, task.id).status, 'passed');
  p.traceLinks = [{ column: 'test', targetId: row.id, specId: other.id, planId: plan.id }];
  assert.notEqual(matrix(p).rows[1].cells.test.state, '合格');
  trace.upsertRecord(p, { ...change, id: 'CHANGE-2', status: 'proposed', approvals: [] });
  assert.equal(cells().test.state, '部分');
  assert.equal(cells().review.state, '部分');
  design.content += '変更';
  assert.equal(cells().test.state, '古い結果');
  change.patch = 'changed';
  assert.equal(cells().review.state, '古い結果');
  assert.equal(cells().implementation.state, '古い結果');
});
