import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readdirSync, symlinkSync } from 'node:fs';
import { setup, launch } from '../../helpers/review.mjs';
import { excel } from '../../helpers/workbook.mjs';
import { context } from '../../../app/integrations/git.mjs';
import { updateProjects, readProjects } from '../../../app/storage/projects.mjs';
import { attachments } from '../../../app/server/attachments.mjs';

function fixture(t) {
  const { repo, aux } = setup(t);
  const c = context(repo);
  updateProjects(c, (db) => {
    db.activeProjectId = 'a';
    db.projects = ['a', 'b'].map((id) => ({
      id,
      records: [],
      links: [],
      documents: [{ id: 'spec', type: 'SPEC', sourceIds: [] }],
      checklists: [{ id: 'inspection' }],
      aiRules: { rules: [{ id: 'rule' }] },
    }));
  });
  return { c, repo, aux };
}
const path = (params) =>
  '/api/attachments?' + new URLSearchParams({ projectId: 'a', kind: 'spec', ...params });
const upload = { action: 'upload', name: '原本.md' };
const mb = 1024 * 1024;
test('認証・送信元・受信量と原本一致、失敗時の保存不変', async (t) => {
  const { repo, c } = fixture(t);
  const { request, url } = await launch(t, repo);
  const before = readProjects(c);
  const send = (body, origin = url.origin) =>
    request(path(upload), {
      method: 'POST',
      body,
      duplex: 'half',
      headers: { Origin: origin, 'Content-Type': 'application/octet-stream' },
    });
  assert.equal((await fetch(new URL(path(), url))).status, 403);
  assert.equal((await send('本文', 'https://example.invalid')).status, 403);
  assert.equal((await send(Buffer.from([255]))).status, 409);
  const bytes = Buffer.alloc(16 * mb, 65);
  const res = await send(bytes);
  assert.equal(res.status, 200);
  const item = await res.json();
  assert.equal(item.size, bytes.length);
  const download = await request(path({ action: 'download', id: item.id }));
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
  assert.equal((await send(Buffer.alloc(bytes.length + 1))).status, 413);
  const stream = async function* () {
    for (let i = 0; i < 17; i++) yield Buffer.alloc(mb);
  };
  assert.equal((await send(stream())).status, 413);
  assert.deepEqual(await (await request(path())).json(), [item]);
  assert.deepEqual(readProjects(c), before);
});
test('種別・対象・案件の分離、削除と解析中の切替', async (t) => {
  const { c } = fixture(t);
  const call = (params, data) => attachments(c, new URL(path(params), 'http://localhost'), data);
  const book = await excel();
  for (const kind of ['spec', 'rule', 'inspection']) {
    const scope = { kind, ownerId: kind };
    const item = await call({ ...scope, ...upload, name: '確認.xlsx' }, book);
    assert.deepEqual(await call(scope), [item]);
    assert.deepEqual(await call({ kind }), []);
    const get = { action: 'download', id: item.id };
    assert.deepEqual(await call({ ...scope, ...get }), book);
    await assert.rejects(call(get));
    await assert.rejects(call({ ...scope, ownerId: 'missing', ...upload }, book));
    await assert.rejects(call({ ...scope, projectId: 'b', ...get }));
    await call({ ...scope, action: 'delete', id: item.id }, Buffer.alloc(0));
    assert.deepEqual(await call(scope), []);
  }
  const pending = call({ ...upload, name: '確認.xlsx' }, book);
  updateProjects(c, (db) => {
    db.activeProjectId = 'b';
  });
  await assert.rejects(pending, /プロジェクト/);
  updateProjects(c, (db) => {
    db.activeProjectId = 'a';
  });
  assert.deepEqual(await call({}), []);
});
test('相対パスと保存先ジャンクションを拒否', async (t) => {
  const { c, aux } = fixture(t);
  const send = (name) =>
    attachments(c, new URL(path({ ...upload, name }), 'http://localhost'), Buffer.from('テスト'));
  for (const name of ['../a.md', 'a\\b.md', 'x.md.exe', 'a:1.md']) await assert.rejects(send(name));
  symlinkSync(aux, join(c.dir, 'attachments'), 'junction');
  await assert.rejects(send('テスト.md'), /保存先/);
  assert.deepEqual(readdirSync(aux), []);
});

test('複数原本がある間は各対象の削除を拒否し、原本を明示削除した後だけ許可する', async (t) => {
  const { repo, c } = fixture(t);
  const { url, request } = await launch(t, repo);
  const post = async (route, data) =>
    request('/api/' + route, {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'a', ...data }),
    });
  const send = (params, body) =>
    request(
      path(params),
      body === undefined
        ? {}
        : {
            method: 'POST',
            body,
            headers: { Origin: url.origin, 'Content-Type': 'application/octet-stream' },
          },
    );
  for (const [kind, route, fields] of [
    ['spec', 'design', { type: 'SPEC', content: '本文' }],
    ['inspection', 'inspection', { purpose: 'test', items: [{ text: '確認' }] }],
    ['rule', 'ai-rules', { kind: 'RULE', text: '規約' }],
  ]) {
    // 自動計画から参照されない従来の仕様で、原本だけによる削除制限を検証する。
    let id;
    if (kind === 'spec') {
      id = 'SPEC-old';
      updateProjects(c, (db) => {
        const p = db.projects[0];
        p.documents.push({ id, title: '試験', sourceIds: [], specIds: [id], ...fields });
        p.records.push({ id, title: '試験', specIds: [id] });
      });
    } else {
      const created = await post(route, { action: 'create', title: '試験', ...fields });
      assert.equal(created.status, 200);
      ({ id } = await created.json());
    }
    const scope = { kind, ownerId: id };
    const originals = [];
    for (const name of ['一.md', '二.md']) {
      const response = await send({ ...scope, ...upload, name }, name);
      assert.equal(response.status, 200);
      originals.push(await response.json());
    }
    const remove = () => post(route, { action: 'delete', id, checklistId: id, kind: 'RULE' });
    const before = readProjects(c);
    while (originals.length) {
      const refused = await remove();
      const first = originals[0];
      const get = { ...scope, action: 'download', id: first.id };
      const download = await send(get);
      assert.equal(refused.status, 409);
      assert.match((await refused.json()).error, /原本を取得/);
      assert.deepEqual(readProjects(c), before);
      assert.deepEqual(new Set(await (await send(scope)).json()), new Set(originals));
      assert.equal(await download.text(), first.name);
      assert.equal((await send({ ...get, action: 'delete' }, '')).status, 200);
      originals.shift();
      assert.deepEqual(new Set(await (await send(scope)).json()), new Set(originals));
    }
    assert.equal((await remove()).status, 200);
  }
});
