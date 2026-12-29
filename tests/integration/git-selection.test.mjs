import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { git, launch, patch, planFile, run, setup } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { apply } from '../../app/services/review/apply.mjs';

test('同じ工程・同じ差分でも案件とルートを照合し、選択先だけをレビュー・適用する', async (t) => {
  const a = setup(t),
    b = setup(t);
  for (const { repo, aux } of [a, b]) {
    run(repo, 'start', planFile(aux));
    run(repo, 'propose', 'prepare', patch(aux, repo, 'initial\n', 'edit\n'));
  }
  const { url, request } = await launch(t, a.repo);
  const post = (path, data) =>
    request(path, {
      method: 'POST',
      headers: { Connection: 'close', Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  const open = async (directory) =>
    (await post('/api/projects', { action: 'create', name: '同名', directory })).json();
  const { activeProjectId: idA } = await open(a.repo);
  const { activeProjectId: idB } = await open(b.repo);
  const state = await (await request('/api/state')).json();
  const c = context(a.repo),
    root = context(b.repo).root;
  assert.equal(state.activeProjectId, idB);
  assert.equal(state.gitRoot, root);
  assert.equal(state.plan.root, root);
  const body = {
    id: 'prepare',
    hash: state.plan.steps[0].digest,
    approved: true,
    activeProjectId: idB,
    gitRoot: root,
  };
  const approve = (fields) => post('/api/apply', { ...body, ...fields });
  assert.equal((await approve({ gitRoot: c.root })).status, 409);
  assert.equal((await approve({ activeProjectId: idA })).status, 409);
  assert.equal((await approve({ activeProjectId: undefined, gitRoot: undefined })).status, 409);
  await post('/api/projects', { action: 'switch', id: idA });
  assert.equal((await approve()).status, 409);
  assert.throws(() => apply(c, body.id, body.hash, body), /作業対象/);
  assert.equal(git(a.repo, 'status', '--porcelain'), '');
  assert.equal(git(b.repo, 'status', '--porcelain'), '');
  await post('/api/projects', { action: 'switch', id: idB });
  const shared = await fetch(new URL('/static/pages/projects/git-selection.js', url));
  if (shared.ok) {
    assert.match(await shared.text(), /confirmSelection/);
    assert.equal((await approve()).status, 200);
  } else {
    // 共通サーバー導入前は第4引数が渡らないため安全側で停止する。
    assert.equal((await approve()).status, 409);
    apply(c, body.id, body.hash, body);
  }
  assert.equal(readFileSync(a.file, 'utf8'), 'initial\n');
  assert.equal(git(b.repo, 'show', ':note.txt'), 'edit\n');
  writeFileSync(b.file, 'unstaged\n');
  const diff = async (kind) => (await (await request('/api/diff/' + kind)).json()).diff;
  assert.match(await diff('staged'), /\+edit/);
  assert.match(await diff('unstaged'), /\+unstaged/);
  assert.match(await (await request('/api/report')).text(), /MM note.txt/);
  assert.doesNotMatch(run(a.repo, 'summary'), /MM note.txt/);
  await post('/api/projects', { action: 'remove', id: idB });
  assert.equal((await approve()).status, 409);
  assert.equal((await approve({ activeProjectId: undefined, gitRoot: undefined })).status, 409);
  assert.equal(git(a.repo, 'status', '--porcelain'), '');
  const inactive = await open(a.aux);
  const empty = await (await request('/api/state')).json();
  assert.equal(empty.activeProjectId, inactive.activeProjectId);
  assert.equal(empty.gitRoot, null);
  assert.equal(empty.plan, null);
  assert.match(empty.summary.status, /Git ルートを選択/);
  assert.equal((await request('/api/report')).status, 409);
  assert.equal((await request('/api/diff/staged')).status, 409);
  assert.equal((await approve()).status, 409);
});
