import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';

test('登録簿を分離し、ロック競合・失敗時に変更を破棄する', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const c = { dir, root: dir, file: join(dir, 'state.json') };
  assert.equal(readProjects(c).activeProjectId, null);
  assert.equal(
    updateProjects(c, (db) => db.projects.push({ id: 'p', records: [], links: [] })),
    1,
  );
  assert.throws(
    () =>
      updateProjects(c, (db) => {
        db.projects = [];
        updateProjects(c, () => {});
      }),
    /別の操作/,
  );
  assert.throws(() => updateProjects(c, async () => {}), /同期/);
  assert.equal(readProjects(c).projects.length, 1);
  assert.throws(() => readProjects({ ...c, root: 'other' }));
  writeFileSync(join(dir, 'projects.json'), 'null');
  assert.throws(() => updateProjects(c, () => {}));
});
