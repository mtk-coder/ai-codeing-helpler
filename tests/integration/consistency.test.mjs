import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { context } from '../../app/integrations/git.mjs';
import { launch, setup } from '../helpers/review.mjs';

const storage = new URL('../../app/storage/projects.mjs', import.meta.url);
test(
  '登録済み資料の照合結果をHTTPで返す',
  {
    skip: !existsSync(storage) && 'プロジェクト管理の共通基盤を組み込んだ環境で実行',
  },
  async (t) => {
    const { readProjects, updateProjects } = await import(storage);
    const { repo } = setup(t);
    const c = context(repo);
    const specId = 'SPEC-s';
    const spec = { id: specId, title: '保存条件', specIds: [specId] };
    updateProjects(c, (db) => {
      db.activeProjectId = 'p';
      db.projects.push({
        id: 'p',
        records: [spec],
        links: [],
        documents: [
          {
            ...spec,
            type: 'SPEC',
            content: '拒否\n\nB',
            sourceIds: [],
          },
          {
            id: 'd',
            type: 'DESIGN',
            title: '保存',
            content: '許可',
            specIds: [specId],
            sourceIds: [specId],
          },
          { id: 'f', type: 'FLOW', title: '分岐', content: '許可', specIds: [], sourceIds: ['d'] },
        ],
      });
    });
    const before = readProjects(c);
    const { url, request } = await launch(t, repo);
    const post = (body, path = '') =>
      request('/api/consistency' + path, {
        method: 'POST',
        headers: { Origin: url.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const res = await post({
      specId,
      checks: [{ fromId: specId, fromLine: 1, toId: 'd', toLine: 1 }],
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(
      data.related.map((doc) => doc.id),
      ['d', 'f'],
    );
    assert.equal(data.results[0].status, 'different');
    const rule = { fromId: specId, toId: 'd', toLine: 1 };
    const mixed = await post({
      specId,
      checks: [
        { ...rule, fromLine: 2, sourceText: 'A', expected: '許可' },
        { ...rule, fromLine: 3 },
        { ...rule, fromLine: 7, sourceText: '削除済み' },
      ],
    });
    assert.equal(mixed.status, 200);
    const { results, uncheckedIds } = await mixed.json();
    assert.deepEqual(
      results.map((r) => r.status),
      ['stale', 'different', 'stale'],
    );
    assert.deepEqual(uncheckedIds, ['f']);
    for (const fromLine of [2, 7]) {
      assert.equal((await post({ specId, checks: [{ ...rule, fromLine }] })).status, 409);
    }
    assert.equal((await post({ specId: 'missing' })).status, 409);
    assert.equal((await post({}, '/missing')).status, 404);
    assert.deepEqual(readProjects(c), before);
    const guarded = { projectId: 'p', expectedProjectId: 'p', specId };
    assert.equal((await post(guarded)).status, 200);
    updateProjects(c, (db) => {
      db.projects.push({ id: 'q', records: [], links: [] });
      db.activeProjectId = 'q';
    });
    const switched = readProjects(c);
    const rejected = await post(guarded);
    assert.equal(rejected.status, 409);
    assert.deepEqual(Object.keys(await rejected.json()), ['error']);
    assert.equal((await post({ projectId: 'p', specId })).status, 200);
    assert.deepEqual(readProjects(c), switched);
  },
);
