import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, realpathSync, readFileSync } from 'node:fs';
import { setup, git } from '../helpers/review.mjs';
import { isolated, serve } from '../helpers/sqlite.mjs';
import { openRegistry, updateProjects, readProjects } from '../../app/storage/projects.mjs';

test('実HTTPで長文、資料、自動タスク、履歴、添付を保存してGit・worktree・保存先を変更', async (t) => {
  const { repo, aux } = isolated(t, setup);
  const root = realpathSync(repo),
    home = realpathSync(aux);
  const other = join(home, 'tree');
  git(repo, 'worktree', 'add', '-q', '--detach', other);
  const a = await serve(t, home);
  const projects = '/api/projects',
    storage = projects + '/storage';
  const post = async (s, url, body) => {
    const r = await s.request(url, body);
    assert.equal(r.status, 200, url);
    return r.json();
  };
  assert.equal((await fetch(new URL(storage, a.url))).status, 403);
  const { activeProjectId: projectId } = await post(a, projects, {
    action: 'create',
    directory: root,
    name: '合成案件',
    defaults: { draftCheck: true },
  });
  const content = '- 保存する\n- 検証する\n\n' + '本文'.repeat(190000);
  await post(a, '/api/design', {
    action: 'create',
    projectId,
    type: 'SPEC',
    title: '要件',
    content,
    sourceIds: [],
  });
  const c = openRegistry(null, home);
  updateProjects(c, (db) => {
    const p = db.projects[0];
    assert.ok(p.tasks.length);
    p.aiRules = {
      instructions: [{ id: 'INS-one', taskId: p.tasks[0].id, instruction: '模擬会話' }],
    };
  });
  updateProjects(c, (db) => {
    const p = db.projects[0],
      taskId = p.tasks[0].id;
    p.aiResults = [
      {
        resultId: 'RESULT-CHAT-synthetic',
        projectId,
        taskId,
        instructionId: 'INS-one',
        chatStage: 'generate',
        status: 'completed',
        text: '模擬応答',
      },
    ];
  });
  const before = readProjects(c);
  const url =
    '/api/attachments?kind=spec&projectId=' +
    projectId +
    '&ownerId=' +
    before.projects[0].documents[0].id;
  const bytes = Buffer.from(content);
  const item = await post(a, url + '&action=upload&name=long.md', bytes);
  const b = await serve(t, home, other, other);
  const state = await post(b, '/api/state');
  assert.equal(state.activeProjectId, projectId);
  assert.equal(state.selectionRevision, 1);
  assert.equal(state.gitRoot, null);
  assert.equal((await b.request('/api/report')).status, 409);
  const folder = join(home, 'target');
  mkdirSync(folder);
  const current = (await post(a, storage)).path;
  const choice = await post(a, storage, { action: 'preview', folder });
  assert.equal(
    (await a.request(storage, { action: 'move', current, ...choice, confirmation: 'wrong' }))
      .status,
    409,
  );
  const next = await post(a, storage, { action: 'preview', folder });
  await post(a, storage, { action: 'move', current, ...next });
  const kept = readFileSync(current);
  const stale = await b.request(projects, { action: 'update', id: projectId, name: '分岐禁止' });
  assert.equal(stale.status, 409);
  assert.match((await stale.json()).error, /再起動/);
  assert.deepEqual(readFileSync(current), kept);
  await a.stop();
  await b.stop();
  const restarted = await serve(t, home, repo, other);
  assert.equal((await post(restarted, storage)).path, next.path);
  assert.equal((await post(restarted, '/api/state')).gitRoot, root);
  assert.deepEqual(readProjects(openRegistry(null, home)), before);
  const response = await restarted.request(url + '&action=download&id=' + item.id);
  assert.equal(response.status, 200);
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(bytes));
  assert.equal(readFileSync(next.path).includes(a.url.hash.slice(1)), false);
  await restarted.stop();
});
