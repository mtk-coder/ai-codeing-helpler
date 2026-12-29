import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { git, launch, patch, planFile, run, setup } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';

test('工程承認は表示時の選択世代を使用し、案件を往復した後の旧要求を拒否する', async (t) => {
  const a = setup(t),
    b = setup(t);
  for (const { repo, aux } of [a, b]) {
    run(repo, 'start', planFile(aux));
    run(repo, 'propose', 'prepare', patch(aux, repo, 'initial\n', 'edit\n'));
  }
  const { url, request } = await launch(t, a.repo);
  const post = (path, body) =>
    request('/api/' + path, {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify(body),
    });
  const state = async () => (await request('/api/state')).json();
  const initial = await state();
  const approve = { id: 'prepare', hash: initial.plan.steps[0].digest, approved: true };
  if (!existsSync(new URL('../../app/services/projects/git-selection.mjs', import.meta.url))) {
    assert.equal((await post('apply', approve)).status, 200);
    assert.equal(git(a.repo, 'show', ':note.txt'), 'edit\n');
    return;
  }
  assert.equal(initial.selectionRevision, 0);
  assert.equal((await post('apply', approve)).status, 409);
  const open = async (directory) =>
    (await (await post('projects', { action: 'create', directory, name: '試験' })).json())
      .activeProjectId;
  const other = await open(b.repo);
  const selected = await open(a.repo);
  const snapshot = () =>
    [a, b].map(({ repo, file }) => [
      git(repo, 'rev-parse', 'HEAD'),
      git(repo, 'status', '--porcelain'),
      git(repo, 'show', ':note.txt'),
      readFileSync(file, 'utf8'),
      readFileSync(context(repo).file, 'utf8'),
    ]);
  const before = snapshot();
  const displayed = async () => {
    const { activeProjectId, gitRoot, selectionRevision } = await state();
    return { ...approve, activeProjectId, gitRoot, selectionRevision };
  };
  const old = await displayed();
  assert.equal(old.activeProjectId, selected);
  for (const invalid of [
    approve,
    { ...old, selectionRevision: undefined },
    { ...old, selectionRevision: '2' },
    { ...old, selectionRevision: -1 },
    { ...old, selectionRevision: old.selectionRevision + 1 },
  ])
    assert.equal((await post('apply', invalid)).status, 409);
  for (const id of [other, selected])
    assert.equal((await post('projects', { action: 'switch', id })).status, 200);
  assert.equal((await post('apply', old)).status, 409);
  assert.deepEqual(snapshot(), before);
  const current = await displayed();
  assert.equal(current.selectionRevision, old.selectionRevision + 2);
  assert.equal((await post('apply', current)).status, 200);
  assert.equal(git(a.repo, 'show', ':note.txt'), 'edit\n');
  assert.deepEqual(snapshot()[1], before[1]);
});
