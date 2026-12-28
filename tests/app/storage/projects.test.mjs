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

import { readFileSync } from 'node:fs';
import { upsertRecord } from '../../../app/core/trace.mjs';

test('自己参照と同一プロジェクト内の参照だけを確定し、越境時は保存を変えない', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'refs-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const c = { dir, root: dir };
  updateProjects(c, (db) => {
    for (const id of ['a', 'b']) {
      const p = { id, records: [], links: [] };
      db.projects.push(p);
      upsertRecord(p, { id: 'TASK-' + id, title: '作業', specIds: ['SPEC-' + id] });
      upsertRecord(p, { id: 'SPEC-' + id, title: '仕様', specIds: ['SPEC-' + id] });
    }
  });
  const file = join(dir, 'projects.json');
  const before = readFileSync(file);
  for (const ref of ['SPEC-b', 'SPEC-missing', 'TASK-a']) {
    assert.throws(
      () =>
        updateProjects(c, (db) =>
          upsertRecord(db.projects[0], { id: 'TASK-a', title: '変更', specIds: [ref] }),
        ),
      /仕様ID/,
    );
    assert.deepEqual(readFileSync(file), before);
  }
  assert.deepEqual(
    readProjects(c).projects[0].records.map((r) => r.specIds),
    [['SPEC-a'], ['SPEC-a']],
  );
});
