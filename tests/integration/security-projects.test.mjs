import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handle } from '../../app/server/security.mjs';

test('プロジェクト登録簿で観点表と検出記録を再取得でき、コード本文は残らない', async (t) => {
  if (!existsSync(new URL('../../app/storage/projects.mjs', import.meta.url)))
    return t.skip('プロジェクト管理基盤の統合後に実行');
  const { updateProjects, readProjects } = await import('../../app/storage/projects.mjs');
  const { createId, upsertRecord, related } = await import('../../app/core/trace.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'security-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const c = { dir, root: dir, file: join(dir, 'state.json') };
  const projectId = createId('PROJECT');
  const specId = createId('SPEC');
  const changeId = createId('CHANGE');
  updateProjects(c, (db) => {
    const project = { id: projectId, records: [], links: [] };
    upsertRecord(project, { id: specId, title: '設定の保存条件' });
    upsertRecord(project, { id: changeId, title: '設定更新', specIds: [specId] });
    db.projects.push(project);
    db.activeProjectId = projectId;
  });
  const url = new URL('http://localhost/api/security');
  const post = (body) => handle({ c, method: 'POST', url, body: { projectId, ...body } });
  const table = await post({ action: 'create', name: '設定', items: ['permission', 'secretLog'] });
  const result = await post({
    action: 'inspect',
    changeId,
    tableId: table.id,
    blocks: [
      {
        path: 'settings.js',
        startLine: 7,
        code: 'updateSettings();\nconsole.log({token:"sample-475"});',
      },
    ],
  });
  const state = await handle({ c, method: 'GET', url });
  assert.deepEqual(state.tables, [table]);
  assert.deepEqual(
    state.results[0].findings.map((f) => f.line),
    [7, 8],
  );
  assert.equal(state.results[0].id, result.id);
  assert.deepEqual(state.results[0].specIds, [specId]);
  const project = readProjects(c).projects[0];
  const indexed = related(project, changeId).records.find((r) => r.id === result.id);
  assert.deepEqual(indexed?.specIds, [specId]);
  assert.ok(related(project, specId).records.some((r) => r.id === result.id));
  assert.doesNotMatch(
    await readFile(join(dir, 'projects.json'), 'utf8'),
    /sample-475|updateSettings|console.log/,
  );
});
