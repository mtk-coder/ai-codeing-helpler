import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, launch, git } from '../../helpers/review.mjs';
import { context } from '../../../app/integrations/git.mjs';
import { updateProjects, readProjects } from '../../../app/storage/projects.mjs';
import { related, upsertRecord } from '../../../app/core/trace.mjs';
import { handle } from '../../../app/server/projects.mjs';

test('APIで末尾の全角空白を保存し、切替後のGit操作は指定した兄弟だけを対象にする', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const plain = join(realpathSync(aux), 'git-test');
  const exact = plain + '\u3000';
  for (const path of [plain, exact]) {
    mkdirSync(path);
    git(path, 'init', '-q');
    writeFileSync(join(path, 'note.txt'), path === plain ? 'other' : 'selected');
  }
  const { url, request } = await launch(t, repo);
  const post = async (body, status = 200) => {
    const response = await request('/api/projects', {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status);
    return response.json();
  };
  const { activeProjectId: id } = await post({ action: 'create', name: '対象', directory: exact });
  assert.equal(readProjects(c).projects[0].directory, exact);
  await post({ action: 'update', id, name: '改名' });
  await post({ action: 'create', name: '兄弟', directory: plain });
  await post({ action: 'switch', id });
  const db = readProjects(c);
  assert.equal(db.activeProjectId, id);
  const directory = db.projects.find((p) => p.id === id).directory;
  assert.equal(directory, exact);
  const target = context(directory);
  assert.equal(target.root, exact);
  assert.equal(target.dir, join(exact, '.git', 'coding-change-review'));
  git(target.root, 'add', '--', 'note.txt');
  assert.equal(git(exact, 'show', ':note.txt'), 'selected');
  assert.equal(git(plain, 'ls-files'), '');
  assert.equal(readFileSync(join(plain, 'note.txt'), 'utf8'), 'other');
  const before = readFileSync(join(c.dir, 'projects.json'));
  for (const invalid of [exact + '\n', ...(process.platform === 'win32' ? [exact + ' '] : [])])
    await post({ action: 'update', id, directory: invalid }, 409);
  assert.deepEqual(readFileSync(join(c.dir, 'projects.json')), before);
});

test('フォルダ選択は認証・同一Origin・本文・作業対象を確認し重複と古い応答を拒否する', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const { url, request } = await launch(t, repo);
  const path = '/api/projects/pick-folder';
  const body = { expectedProjectId: '' };
  const headers = { Origin: url.origin, 'Content-Type': 'application/json' };
  const post = { method: 'POST', headers, body: JSON.stringify(body) };
  assert.equal((await fetch(new URL(path, url), post)).status, 403);
  assert.equal(
    (await request(path, { ...post, headers: { ...headers, Origin: 'https://example.test' } }))
      .status,
    403,
  );
  assert.equal((await request(path)).status, 404);
  assert.equal(
    (await request(path, { ...post, body: JSON.stringify({ ...body, command: 'x' }) })).status,
    409,
  );
  const args = { c, method: 'POST', url: new URL(path, url), body };
  const delayed = Promise.withResolvers();
  const first = handle(args, () => delayed.promise);
  await assert.rejects(
    handle(args, () => null),
    /進行中/,
  );
  handle({
    ...args,
    url: new URL('/api/projects', url),
    body: { action: 'create', name: 'A', directory: repo },
  });
  delayed.resolve(aux);
  await assert.rejects(first, /作業対象/);
  await assert.rejects(
    handle(args, () => null),
    /作業対象/,
  );
  body.expectedProjectId = readProjects(c).activeProjectId;
  const cancel = Promise.withResolvers();
  const pending = handle(args, () => cancel.promise);
  const next = handle({
    ...args,
    url: new URL('/api/projects', url),
    body: { action: 'create', name: 'B', directory: aux },
  });
  cancel.resolve(null);
  await assert.rejects(pending, /作業対象/);
  body.expectedProjectId = next.activeProjectId;
  assert.deepEqual(await handle(args, () => null), { cancelled: true });
  assert.deepEqual(await handle(args, () => repo), { directory: c.root, gitRoot: c.root });
});

test('HTTPで登録・切替・関連検索し、解除後もソースを維持する', async (t) => {
  const { repo, aux, file } = setup(t);
  const c = context(repo);
  const { url, request } = await launch(t, repo);
  const path = '/api/projects';
  const post = async (body) => {
    const res = await request(path, {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  assert.equal((await fetch(new URL(path, url))).status, 403);
  assert.equal((await request(path, { method: 'POST' })).status, 403);
  const { activeProjectId: id } = await post({
    action: 'create',
    name: 'A',
    directory: repo,
    defaults: { rules: ['r'] },
  });
  updateProjects(c, (db) => upsertRecord(db.projects[0], { id: 'SPEC-a', title: '条件' }));
  const other = await post({ action: 'create', name: 'B', directory: aux });
  for (const action of ['update', 'remove']) {
    const stale = await request(path + '?expectedProjectId=' + id, {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, id, name: 'stale' }),
    });
    assert.equal(stale.status, 409);
  }
  assert.equal(readProjects(c).projects[0].name, 'A');
  const lookup = (pid) => request('/api/related?projectId=' + pid + '&id=SPEC-a');
  assert.equal((await lookup(other.activeProjectId)).status, 409);
  assert.equal((await (await lookup(id)).json()).records[0].title, '条件');
  await post({ action: 'switch', id });
  const view = await (await request(path)).json();
  assert.equal(view.activeProjectId, id);
  assert.deepEqual(view.projects[0].defaults.rules, ['r']);
  assert.equal(view.projects[0].records.length, 1);
  await post({ action: 'remove', id });
  assert.equal(readProjects(c).activeProjectId, null);
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
  assert.notEqual(
    (await post({ action: 'create', directory: repo, name: 'A' })).activeProjectId,
    id,
  );
});

test('旧TESTとRUNの検索範囲を直接検索とHTTPで揃え、実行履歴は保持する', async (t) => {
  const { repo } = setup(t);
  const c = context(repo);
  const { request } = await launch(t, repo);
  const specIds = ['SPEC-A', 'SPEC-B'];
  const row = {
    id: 'TEST-T',
    title: '保存',
    changeId: 'CHANGE-C',
    designId: 'DESIGN-D',
    specIds,
    runs: [{ id: 'RUN-R', status: 'passed', executedAt: '2026-12-27T00:00:00Z' }],
  };
  const project = {
    id: 'p',
    name: 'P',
    testCases: [row],
    records: [
      ...specIds.map((id) => ({ id, title: id, specIds: [id] })),
      { id: row.designId, title: '設計', specIds: ['SPEC-A'] },
      { id: row.changeId, title: '変更', specIds: ['SPEC-B'], status: 'superseded' },
      { id: row.id, title: row.title, specIds },
      { id: 'RUN-R', title: '保存 / passed', specIds },
    ],
    links: [
      { fromId: row.id, toId: row.designId, relation: 'basedOn' },
      { fromId: row.id, toId: row.changeId, relation: 'verifies' },
      { fromId: 'RUN-R', toId: row.id, relation: 'executes' },
    ],
  };
  async function check(id) {
    const before = structuredClone(project);
    updateProjects(c, (db) => {
      db.activeProjectId = 'p';
      db.projects = [project];
    });
    const local = related(project, id);
    const response = await request('/api/related?projectId=p&id=' + id);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), local);
    assert.deepEqual(project, before);
    assert.deepEqual(readProjects(c).projects[0], before);
    return local;
  }
  const isolated = await check('SPEC-A');
  assert.deepEqual(
    isolated.records.map((r) => r.id),
    ['SPEC-A', 'DESIGN-D'],
  );
  assert.deepEqual(isolated.links, []);
  assert.throws(() => related(project, row.id), /見つかりません/);
  assert.equal((await request('/api/related?projectId=p&id=RUN-R')).status, 409);
  const list = await (await request('/api/projects')).json();
  assert.equal(list.projects[0].records.length, 4);
  for (const reverse of [false, true]) {
    const [fromId, toId] = reverse ? [row.designId, row.changeId] : [row.changeId, row.designId];
    project.links.push({ fromId, toId, relation: 'implements' });
    const direct = await check(row.id);
    assert.deepEqual(direct.records.find((r) => r.id === row.id).specIds, []);
    assert.doesNotMatch(JSON.stringify(direct), /passed/);
    project.links.pop();
  }
  project.records[3].specIds = ['SPEC-A', 'SPEC-B'];
  const result = await check('SPEC-A');
  const run = result.records.find((r) => r.id === 'RUN-R');
  assert.equal(run.historical, true);
  assert.equal(run.caseId, row.id);
  assert.match(run.title, /実行履歴/);
  assert.doesNotMatch(JSON.stringify(result), /passed/);
  assert.deepEqual(run.specIds, ['SPEC-A']);
  assert.deepEqual(result.records.find((r) => r.id === row.id).specIds, ['SPEC-A']);
  assert.ok(result.links.some((l) => l.relation === 'executes'));
  assert.ok(!(await check('SPEC-B')).records.some((r) => r.id === row.id || r.id === 'RUN-R'));
});

test('初期設定の照合を省略した旧APIと、正しい照合値だけを許可する更新を区別する', async (t) => {
  const { repo } = setup(t);
  const { url, request } = await launch(t, repo);
  const send = async (data, query = '', status = 200) => {
    const r = await request('/api/projects' + query, {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    assert.equal(r.status, status);
    return r.json();
  };
  const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const { activeProjectId: id } = await send({ action: 'create', name: '合成', directory: repo });
  const q = '?expectedProjectId=' + id + '&expectedDefaultsHash=';
  const original = { 既存: ['日本語'], nested: { value: 1 }, ruleIds: [] };
  const update = { action: 'update', id, defaults: original };
  await send(update, q + hash({}));
  const h = hash(original);
  for (const invalid of [
    '',
    h.slice(1),
    h.toUpperCase(),
    'g'.repeat(64),
    h + '&expectedDefaultsHash=' + h,
    hash({}),
  ]) {
    await send({ ...update, name: '変更不可', defaults: {} }, q + invalid, 409);
  }
  const {
    projects: [p],
  } = await (await request('/api/projects')).json();
  assert.equal(p.name, '合成');
  assert.deepEqual(p.defaults, original);
  await send({ ...update, defaults: { next: 1 } }, q + h);
  await send(update, q + h, 409);
  await send(update);
});
