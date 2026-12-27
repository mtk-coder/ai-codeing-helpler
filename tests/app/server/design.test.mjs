import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handle } from '../../../app/server/design.mjs';

const url = new URL('http://localhost/api/design?projectId=p');

test('対象外のルートを通過し、指定プロジェクトだけを返す', () => {
  assert.equal(handle({ method: 'GET', url: new URL('/', url) }), undefined);
  const storage = {
    readProjects: () => ({ projects: [{ id: 'other', documents: [{}] }, { id: 'p' }] }),
  };
  const get = (query) => handle({ method: 'GET', url: new URL(query, url) }, { storage });
  assert.deepEqual(get('?projectId=p'), { documents: [], plans: [] });
  assert.throws(() => get('?projectId=x'), /プロジェクト/);
  assert.throws(() => get('?projectId=p&id=x'), /見つかりません/);
});

const installed = existsSync(new URL('../../../app/storage/projects.mjs', import.meta.url));
test(
  '共通登録簿から計画を再読込し、仕様と工程を双方向に追跡する',
  { skip: installed ? false : '共通基盤 #7 が必要' },
  async (t) => {
    const { readProjects, updateProjects } = await import('../../../app/storage/projects.mjs');
    const { related } = await import('../../../app/core/trace.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'design-'));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
    const c = { dir, root: dir };
    updateProjects(c, (db) =>
      db.projects.push(...['p', 'q'].map((id) => ({ id, records: [], links: [] }))),
    );
    const post = (body) => handle({ c, method: 'POST', url, body: { projectId: 'p', ...body } });
    const create = { action: 'create', title: '保存', content: '必須' };
    const spec = post({ ...create, type: 'SPEC' });
    const design = post({ ...create, type: 'DESIGN', sourceIds: [spec.id] });
    assert.throws(
      () => post({ ...create, projectId: 'q', type: 'FLOW', sourceIds: [design.id] }),
      /出典/,
    );
    const plan = post({
      action: 'plan',
      sourceIds: [design.id],
      title: '実装',
      steps: [{ title: '検証' }, { title: '保存', dependsOn: [1] }],
    });
    const saved = handle({ c, method: 'GET', url: new URL('?projectId=p&id=' + plan.id, url) });
    assert.deepEqual(saved, plan);
    assert.match(saved.id, /^PLAN-[a-f0-9-]{36}$/);
    const [first, last] = saved.steps;
    assert.match(first.id, /^STEP-[a-f0-9-]{36}$/);
    assert.deepEqual(last.dependsOn, [first.id]);
    const p = readProjects(c).projects[0];
    assert.ok(related(p, spec.id).records.some((r) => r.id === last.id));
    assert.ok(related(p, last.id).records.some((r) => r.id === spec.id));
  },
);
