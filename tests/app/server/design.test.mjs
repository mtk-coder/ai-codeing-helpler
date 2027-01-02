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
    readWithVersions: (_, fn) => fn({ projects: [{ id: 'other', documents: [{}] }, { id: 'p' }] }),
  };
  const get = (query) => handle({ method: 'GET', url: new URL(query, url) }, { storage });
  assert.deepEqual(get('?projectId=p'), {
    documents: [],
    plans: [],
    designChecks: { specs: {}, designs: {} },
    signer: null,
  });
  assert.throws(() => get('?projectId=x'), /プロジェクト/);
  assert.throws(() => get('?projectId=p&id=x'), /見つかりません/);
});

const installed = existsSync(new URL('../../../app/storage/projects.mjs', import.meta.url));
const integration = { skip: installed ? false : '共通基盤 #7 が必要' };

async function api(t) {
  const { repo, aux } = setup(t);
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
    aux,
    send,
    get,
    projectId,
    post: (body, expected) => send('/api/design', { projectId, ...body }, expected),
    list: () => get('/api/design?projectId=' + projectId),
    related: (id) => get('/api/related?projectId=' + projectId + '&id=' + id),
  };
}

test(
  'HTTPで保存前に対象が切り替わったら全操作を拒否し、旧APIの明示指定は維持する',
  integration,
  async (t) => {
    const { aux, send, get, projectId, post, list } = await api(t);
    const create = { action: 'create', type: 'SPEC', title: '仕様', content: '条件' };
    const guarded = '/api/design?expectedProjectId=' + projectId;
    const spec = await send(guarded, { projectId, ...create });
    const { activeProjectId: other } = await send('/api/projects', {
      action: 'create',
      name: '別',
      directory: aux,
    });
    const snapshot = async () =>
      Promise.all([list(), get('/api/design?projectId=' + other), get('/api/projects')]);
    const before = await snapshot();
    for (const body of [
      create,
      { action: 'update', id: spec.id, title: '変更' },
      { action: 'delete', id: spec.id },
      { action: 'plan', title: '計画', sourceIds: [spec.id], steps: [{ title: '検証' }] },
    ]) {
      assert.match((await send(guarded, { projectId, ...body }, 409)).error, /プロジェクト/);
    }
    await send(guarded, { projectId: other, ...create }, 409);
    await send('/api/design?expectedProjectId=' + other, { projectId, ...create }, 409);
    await send('/api/design?expectedProjectId=', { projectId: other, ...create }, 409);
    await send(guarded + '&expectedProjectId=' + other, { projectId: other, ...create }, 409);
    assert.deepEqual(await snapshot(), before);
    await post({ action: 'update', id: spec.id, content: '互換' });
    assert.equal((await list()).documents[0].content, '互換');
  },
);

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

for (const guarded of [false, true])
  test(
    (guarded ? '期待対象あり' : '旧API') + 'で同長の日本語本文を更新し、16 MiBの境界を守る',
    integration,
    async (t) => {
      const { projectId, send, list } = await api(t);
      const path = guarded ? '/api/design?expectedProjectId=' + projectId : '/api/design';
      const post = (body, status) => send(path, { projectId, ...body }, status);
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
      const max = await post(fill(create, guarded ? 16777216 : 64000));
      await post({
        action: 'update',
        id: max.id,
        title: max.title,
        content: max.content.replaceAll('あ', 'う'),
        sourceIds: max.sourceIds,
      });
      if (guarded)
        assert.equal(
          (await list()).documents.find((doc) => doc.id === max.id).content,
          max.content.replaceAll('あ', 'う'),
        );
      const limit = fill(update, 65536);
      assert.equal((await post(limit)).content, limit.content);
      assert.equal(await readContent(), limit.content);
      const before = await list();
      await post(fill(create, 16777217), 413);
      assert.deepEqual(await list(), before);
      await post(fill(update, 16777217 + JSON.stringify({ id }).length - 1), 413);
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

test(
  '直前の一括反映を発行済みIDで保持し、別案件からの読取と不正な上書きを拒否',
  integration,
  async (t) => {
    const { aux, send, get, projectId, post, list } = await api(t);
    const draftUndo = [{ start: 0, before: '原文', after: '修正版' }];
    const doc = await post({
      action: 'create',
      type: 'DESIGN',
      title: '下書き',
      content: '修正版',
      draftUndo,
    });
    const path = '/api/design?projectId=' + projectId + '&id=' + doc.id + '&undo=1';
    const saved = await get(path);
    assert.deepEqual(saved.record.changes, draftUndo);
    assert.equal(saved.record.projectId, projectId);
    assert.equal(saved.record.id, doc.id);
    assert.deepEqual((await list()).documents, [doc]);
    await post({ action: 'update', id: doc.id, draftUndo: [{ start: -1 }] }, 409);
    assert.deepEqual(await get(path), saved);
    await send('/api/projects', { action: 'create', name: '別案件', directory: aux });
    assert.match((await get(path)).error, /取消対象/);
    await send('/api/projects', { action: 'switch', id: projectId });
    assert.notEqual((await get(path)).selectionRevision, saved.selectionRevision);
    const update = { action: 'update', id: doc.id };
    await post({ ...update, title: '改題' });
    const renamed = await get(path);
    assert.deepEqual(renamed.record.changes, draftUndo);
    assert.notEqual(renamed.record.revision, saved.record.revision);
    for (const input of [
      {},
      { undoCleared: true, undoRevision: saved.record.revision },
      { draftUndo: null },
      { draftUndo: [{ start: 0, length: 3, before: '旧' }], undoRevision: renamed.record.revision },
    ]) {
      await post({ ...update, title: '失敗', content: '原文', ...input }, 409);
      assert.deepEqual(await get(path), renamed);
    }
    await post({
      ...update,
      content: '原文',
      undoCleared: true,
      undoRevision: renamed.record.revision,
    });
    assert.equal((await get(path)).record, undefined);
  },
);

test(
  'HTTPで長文の反映範囲を復元し、記録込み16 MiBの境界超過時は全体を拒否する',
  integration,
  async (t) => {
    const { post, list, get, projectId } = await api(t);
    const after = 'あ'.repeat(2800000);
    const create = {
      action: 'create',
      type: 'DESIGN',
      title: '容量',
      content: after + '/乙節/丙節',
      sourceIds: [],
      undoConflict: false,
    };
    const range = { start: 0, before: '甲節' };
    await post({ ...create, draftUndo: [{ ...range, after }] }, 413);
    const compact = { ...create, draftUndo: [{ ...range, length: after.length }] };
    const size = 16 * 1024 * 1024;
    const padding = size - Buffer.byteLength(JSON.stringify({ projectId, ...compact }));
    const exact = { ...compact, content: compact.content + 'x'.repeat(padding) };
    await post({ ...exact, content: exact.content + 'x' }, 413);
    assert.equal((await list()).documents.length, 0);
    const doc = await post(exact);
    const saved = await get('/api/design?projectId=' + projectId + '&id=' + doc.id + '&undo=1');
    assert.ok(saved.document.content === exact.content);
    assert.ok(saved.record.changes[0].after === after);
  },
);

test(
  'HTTPで未保存の反映取消後に元の記録をずらして保存し、再取得した版でのみ次の反映を保存する',
  integration,
  async (t) => {
    const { post, get, projectId } = await api(t);
    const { id } = await post({
      action: 'create',
      type: 'DESIGN',
      title: '既存',
      content: '甲節/乙節',
      draftUndo: [{ start: 0, before: '原文', length: 2 }],
    });
    const read = () => get('/api/design?projectId=' + projectId + '&id=' + id + '&undo=1');
    const first = await read();
    const update = { action: 'update', id };
    await post({
      ...update,
      content: '手入力甲節/乙節',
      draftUndo: [{ start: 3, before: '原文', length: 2 }],
      undoRevision: first.record.revision,
    });
    const saved = await read();
    assert.deepEqual(saved.record.changes, [{ start: 3, before: '原文', after: '甲節' }]);
    const next = {
      ...update,
      content: '手入力甲節/新案',
      draftUndo: [{ start: 6, before: '乙節', length: 2 }],
    };
    await post(next, 409);
    await post({ ...next, undoRevision: first.record.revision }, 409);
    assert.deepEqual(await read(), saved);
    await post({ ...next, undoRevision: (await read()).record.revision });
    const current = await read();
    assert.deepEqual(current.record.changes, [{ start: 6, before: '乙節', after: '新案' }]);
    assert.equal(current.document.content, next.content);
  },
);
