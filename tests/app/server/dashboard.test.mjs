import test from 'node:test';
import assert from 'node:assert/strict';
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
