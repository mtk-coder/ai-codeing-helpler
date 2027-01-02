import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../../helpers/review.mjs';
import { createId } from '../../../app/core/trace.mjs';
import { updateProjects } from '../../../app/storage/projects.mjs';
import { jsonLimit, streamLimit } from '../../../app/server/request-size.mjs';

test('更新の加算は各対象の発行済みIDだけで、観点表は同一行の重複や他表のIDを拒否', (t) => {
  const { repo, aux } = setup(t);
  const c = { root: repo, dir: aux };
  const projectId = createId('PROJECT'),
    taskId = createId('TASK'),
    planId = createId('PLAN'),
    checklistId = createId('CHECKLIST'),
    id = createId('ITEM');
  const rule = createId('RULE'),
    template = createId('TEMPLATE'),
    spec = createId('SPEC');
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
    db.projects = [
      {
        id: projectId,
        records: [],
        links: [],
        tasks: [{ id: taskId, planId }],
        checklists: [{ id: checklistId, items: [{ id }] }],
        documents: [{ id: spec, type: 'SPEC' }],
        aiRules: { rules: [{ id: rule }], templates: [{ id: template }] },
      },
    ];
  });
  const mb = 1024 * 1024;
  const limit = (path, data) =>
    jsonLimit(c, '/api/' + path, { action: 'update', projectId, ...data }, 17 * mb);
  assert.equal(limit('projects', { id: projectId }), 16 * mb + 52);
  assert.equal(limit('tasks', { taskId, planId }), 16 * mb + 53);
  assert.equal(limit('tasks', { taskId, planId: 'other' }), 16 * mb);
  assert.equal(limit('design', { id: spec }), 16 * mb + 49);
  assert.equal(limit('ai-rules', { kind: 'RULE', id: rule }), mb + 49);
  assert.equal(limit('ai-rules', { kind: 'TEMPLATE', id: template }), mb + 53);
  assert.equal(limit('ai-rules', { kind: 'RULE', id: template }), mb);
  assert.equal(limit('inspection', { checklistId, changes: [{ id }] }), 16 * mb + 114);
  assert.equal(limit('inspection', { checklistId, items: [{ id }] }), 16 * mb + 112);
  for (const changes of [
    [{ id }, { id }],
    [{ id: createId('ITEM') }],
    [{ id: 'x'.repeat(100000) }],
  ])
    assert.equal(limit('inspection', { checklistId, changes }), 16 * mb);
  assert.equal(limit('design', { id: spec, projectId: 'other' }), 16 * mb);
  assert.equal(limit('design', { id: 'x'.repeat(100000) }), 16 * mb);
  assert.equal(streamLimit('/api/inspection'), 32 * mb);
  assert.equal(streamLimit('/api/ai-rules/instructions'), mb);
});

test('2段目の記録は、入力の大きさに合わせた上限だけを受け取る', () => {
  const kb = 1024;
  for (const [path, size] of [
    ['/api/requirements', kb * kb],
    ['/api/ledger', kb * kb],
    ['/api/baselines', 128 * kb],
    ['/api/phase-decisions', 128 * kb],
    ['/api/unknown', 4096],
  ]) {
    assert.equal(streamLimit(path), size, path);
    assert.equal(jsonLimit({}, path, { action: 'update' }, size + 1), size, path);
  }
});
