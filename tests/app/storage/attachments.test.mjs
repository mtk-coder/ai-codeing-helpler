import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { setup, launch } from '../../helpers/review.mjs';
import { context } from '../../../app/integrations/git.mjs';
import { attachmentIndex } from '../../../app/storage/attachments.mjs';
import { updateProjects, readProjects } from '../../../app/storage/projects.mjs';
import { attachments } from '../../../app/server/attachments.mjs';

test('原本がある案件の解除で選択・世代・登録簿を変更せず、旧版の孤立原本は別案件から管理できない', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  updateProjects(c, (db) => {
    db.activeProjectId = 'a';
    db.selectionRevision = 7;
    db.projects = ['a', 'b'].map((id, i) => ({
      id,
      name: id,
      directory: i ? aux : repo,
      links: [],
      records: [],
      documents: [{ id: 'x', type: 'SPEC' }],
    }));
  });
  const { url, request } = await launch(t, repo);
  const call = (params, bytes) =>
    attachments(
      c,
      new URL(
        '/api/attachments?' + new URLSearchParams({ projectId: 'a', kind: 'spec', ...params }),
        url,
      ),
      bytes,
    );
  const upload = { action: 'upload', name: '仕様.md' };
  const original = Buffer.from('仕様書');
  const item = await call({ ...upload, ownerId: 'x' }, original);
  const file = join(c.dir, 'projects.json');
  const remove = () =>
    request('/api/projects', {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'remove', id: 'a' }),
    });
  async function blocked() {
    const before = readFileSync(file);
    const response = await remove();
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /案件を解除できません/);
    assert.deepEqual(readFileSync(file), before);
    assert.equal(readProjects(c).activeProjectId, 'a');
  }
  await blocked();
  const recovery = { orphan: '1', id: item.id };
  assert.deepEqual(await call({ orphan: '1' }), []);
  await assert.rejects(call({ ...recovery, action: 'delete' }, Buffer.alloc(0)));
  // 旧版で対象だけが削除された登録簿を再現。
  const db = readProjects(c);
  db.projects[0].documents = [];
  writeFileSync(file, JSON.stringify(db));
  await blocked();
  updateProjects(c, (db) => {
    db.projects[1].name = '変更';
    db.activeProjectId = 'b';
  });
  assert.deepEqual(await call({ orphan: '1', projectId: 'b' }), []);
  for (const projectId of ['a', 'b']) {
    await assert.rejects(call({ ...recovery, projectId, action: 'download' }));
    await assert.rejects(call({ ...recovery, projectId, action: 'delete' }, Buffer.alloc(0)));
  }
  updateProjects(c, (db) => {
    db.activeProjectId = 'a';
  });
  assert.deepEqual(await call({ orphan: '1' }), [item]);
  assert.deepEqual(await call({ ...recovery, action: 'download' }), original);
  await assert.rejects(call({ ...upload, orphan: '1' }, original));
  await call({ ...recovery, action: 'delete' }, Buffer.alloc(0));
  const shared = await call(upload, original);
  await blocked();
  await call({ action: 'delete', id: shared.id }, Buffer.alloc(0));
  assert.deepEqual(readdirSync(attachmentIndex(c, 'a').dir), []);
  assert.equal((await remove()).status, 200);
  assert.equal(readProjects(c).activeProjectId, null);
});

test('案件の100件枠は対象削除の拒否で変わらず原本削除でのみ解放される', async (t) => {
  const { repo } = setup(t);
  const c = context(repo);
  updateProjects(c, (db) => {
    db.activeProjectId = 'a';
    db.projects = [{ id: 'a', records: [], links: [], aiRules: { rules: [{ id: 'r' }] } }];
  });
  const call = (params, data) =>
    attachments(
      c,
      new URL(
        'http://localhost/?' +
          new URLSearchParams({ projectId: 'a', kind: 'rule', ownerId: 'r', ...params }),
      ),
      data,
    );
  const add = () => call({ action: 'upload', name: '規約.md' }, Buffer.from('原本'));
  const first = await add();
  for (let i = 1; i < 100; i++) await add();
  const before = attachmentIndex(c, 'a').items;
  assert.throws(
    () =>
      updateProjects(c, (db) => {
        db.projects[0].aiRules.rules = [];
      }),
    /原本/,
  );
  assert.deepEqual(attachmentIndex(c, 'a').items, before);
  await assert.rejects(add(), /100件/);
  await call({ action: 'delete', id: first.id }, Buffer.alloc(0));
  await add();
  assert.equal(attachmentIndex(c, 'a').items.length, 100);
});
