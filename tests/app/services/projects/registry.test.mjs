import { test } from 'node:test';
import assert from 'node:assert/strict';
import { change } from '../../../../app/services/projects/registry.mjs';
import { tmpdir } from 'node:os';

test('登録の入力検証と機能別の設定の保持', () => {
  const db = { projects: [], activeProjectId: null };
  const input = { action: 'create', directory: tmpdir(), name: 'A' };
  for (const bad of [{ directory: '.' }, { name: ' ' }, { defaults: [] }, { language: null }])
    assert.throws(() => change(db, { ...input, ...bad }));
  const { activeProjectId: id } = change(db, input);
  assert.throws(() => change(db, input), /登録済み/);
  db.projects[0].other = 'private';
  const view = change(db, { action: 'update', id, name: 'B', records: [{ id: 'fake' }] });
  assert.equal(db.projects[0].other, 'private');
  assert.equal(view.projects[0].other, undefined);
  assert.deepEqual(view.projects[0].records, []);
  assert.equal(view.projects[0].id, id);
  assert.equal(view.projects[0].name, 'B');
  assert.throws(() => change(db, { action: 'switch', id: 'missing' }));
});
