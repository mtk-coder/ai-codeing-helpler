import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../../../app/core/patch.mjs';
import { dashboard } from '../../../app/server/dashboard.mjs';

test('設計対応、旧レビュー、空案件、提案オフを区別', () => {
  const project = { records: [] };
  assert.equal(dashboard(project).next, null);
  project.toolSettings = { disabled: ['suggest_next_task'] };
  project.documents = [
    { type: 'SPEC', id: 'A' },
    { type: 'SPEC', id: 'B' },
    { type: 'DESIGN', specIds: ['A'] },
    { type: 'DESIGN', specIds: ['B'], deleted: true },
  ];
  project.inspections = [{ purpose: 'review', items: [{ status: 'pass' }], targetId: 'missing' }];
  const result = dashboard(project);
  assert.deepEqual(result.design, [1, 2]);
  assert.deepEqual(result.review, [0, 1]);
  assert.deepEqual(result.next, { disabled: true });
  assert.equal(result.total, 0);
});

test('最新レビューの判定と合否を分け、同数の観点の差し替えも検出する', () => {
  const target = { id: 'CHANGE-a', title: '変更' };
  const item = { id: 'ITEM-a', text: '入力欄' };
  const table = { id: 'CHECKLIST-a', purpose: 'review', items: [item] };
  const run = {
    id: 'INSPECTION-a',
    targetId: target.id,
    checklistId: table.id,
    purpose: 'review',
    targetHash: digest(JSON.stringify(target)),
    items: [{ ...item, status: 'fail' }],
  };
  const project = { id: 'PROJECT-a', records: [target], checklists: [table], inspections: [run] };
  assert.deepEqual(dashboard(project).review, [1, 1]);
  for (const other of [
    { ...item, text: '改訂' },
    { ...item, id: 'ITEM-b' },
  ]) {
    table.items = [other];
    assert.deepEqual(dashboard(project).review, [0, 1]);
  }
  table.items = [item];
  const pending = { ...run, id: 'INSPECTION-b', items: [{ ...item, status: 'pending' }] };
  project.inspections.push({ ...pending, projectId: 'PROJECT-b' });
  assert.deepEqual(dashboard(project).review, [1, 1]);
  project.inspections.push(pending);
  assert.deepEqual(dashboard(project).review, [0, 1]);
});
