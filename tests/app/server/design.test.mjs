import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handle } from '../../../app/server/design.mjs';
import { launch, setup } from '../../helpers/review.mjs';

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
const integration = { skip: installed ? false : '共通基盤 #7 が必要' };

async function api(t) {
  const { repo } = setup(t);
  const { url, request } = await launch(t, repo);
  const send = async (path, body, expected = 200) => {
    const response = await request(path, {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  };
  const { activeProjectId: projectId } = await send('/api/projects', {
    action: 'create',
    name: '設計',
    directory: repo,
  });
  const get = async (path) => (await request(path)).json();
  return {
    projectId,
    post: (body, expected) => send('/api/design', { projectId, ...body }, expected),
    list: () => get('/api/design?projectId=' + projectId),
    related: (id) => get('/api/related?projectId=' + projectId + '&id=' + id),
  };
}

test(
  'HTTPで未関連の計画を拒否し、関連付け後は仕様と工程の双方から追跡できる',
  integration,
  async (t) => {
    const { post, list, related } = await api(t);
    const create = { action: 'create', title: '保存', content: '必須' };
    const spec = await post({ ...create, type: 'SPEC' });
    const design = await post({ ...create, type: 'DESIGN' });
    const input = {
      action: 'plan',
      title: '実装',
      sourceIds: [design.id],
      steps: [{ title: '検証' }],
    };
    const before = await list();
    const links = await related(design.id);
    assert.match((await post(input, 409)).error, /仕様/);
    assert.deepEqual(await list(), before);
    assert.deepEqual(await related(design.id), links);
    await post({ action: 'update', id: design.id, sourceIds: [spec.id] });
    const plan = await post(input);
    const step = plan.steps[0].id;
    assert.deepEqual(plan.specIds, [spec.id]);
    assert.ok((await related(spec.id)).records.some((r) => r.id === step));
    assert.ok((await related(step)).records.some((r) => r.id === spec.id));
  },
);

test(
  'HTTPで同長の日本語本文を更新し、作成4096・更新4224バイトの境界を守る',
  integration,
  async (t) => {
    const { projectId, post, list } = await api(t);
    const bytes = (body) => Buffer.byteLength(JSON.stringify({ projectId, ...body }));
    const fill = (body, size) => ({
      ...body,
      content: body.content + 'x'.repeat(size - bytes(body)),
    });
    const create = { action: 'create', type: 'SPEC', title: 'x', content: 'あ'.repeat(1320) };
    assert.equal(bytes(create), 4077);
    const { id } = await post(create);
    const readContent = async () => (await list()).documents.find((doc) => doc.id === id).content;
    assert.equal(await readContent(), create.content);
    const update = { action: 'update', id, content: 'い'.repeat(1320) };
    assert.equal(bytes(update), 4100);
    assert.equal((await post(update)).content, update.content);
    assert.equal(await readContent(), update.content);
    const max = await post(fill(create, 4096));
    await post({
      action: 'update',
      id: max.id,
      title: max.title,
      content: max.content,
      sourceIds: max.sourceIds,
    });
    const limit = fill(update, 4224);
    assert.equal((await post(limit)).content, limit.content);
    assert.equal(await readContent(), limit.content);
    const before = await list();
    await post(fill(create, 4097), 413);
    assert.deepEqual(await list(), before);
    await post(fill(update, 4225), 413);
    assert.deepEqual(await list(), before);
  },
);

test('共通登録簿から計画を再読込し、仕様と工程を双方向に追跡する', integration, async (t) => {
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
  const before = readProjects(c);
  assert.throws(() => post({ ...create, type: 'SPEC', content: 'あ'.repeat(1400) }), /4224/);
  assert.deepEqual(readProjects(c), before);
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
});
