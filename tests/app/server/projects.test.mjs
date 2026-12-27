import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup, launch } from '../../helpers/review.mjs';
import { context } from '../../../app/integrations/git.mjs';
import { updateProjects, readProjects } from '../../../app/storage/projects.mjs';
import { upsertRecord } from '../../../app/core/trace.mjs';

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
