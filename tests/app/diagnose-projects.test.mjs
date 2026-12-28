import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { setup } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { change } from '../../app/services/projects/registry.mjs';

test('旧登録簿の無関係な更新、読取専用診断、明示修復、再発防止', (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  mkdirSync(c.dir, { recursive: true });
  const file = join(c.dir, 'projects.json');
  const db = readProjects(c);
  change(db, { action: 'create', name: 'private A', directory: repo });
  change(db, { action: 'create', name: 'private B', directory: aux });
  const [a, b] = db.projects;
  a.records.push({ id: 'SPEC-a', title: 'private', specIds: ['SPEC-a'] });
  const task = {
    id: 'TASK-t',
    title: 'private',
    planId: 'PLAN-p',
    specIds: ['SPEC-a'],
    status: 'pending',
    dependsOn: [],
    stepId: null,
  };
  const plan = { id: 'PLAN-p', title: 'private', specIds: ['SPEC-b'], steps: [] };
  b.records.push(
    { id: 'SPEC-b', title: 'private', specIds: ['SPEC-b'] },
    structuredClone(plan),
    structuredClone(task),
  );
  b.plans = [plan];
  b.tasks = [task];
  b.links.push({ fromId: plan.id, toId: task.id, relation: 'hasTask' });
  const write = (data) => writeFileSync(file, JSON.stringify(data));
  write(db);
  updateProjects(c, (d) => change(d, { action: 'update', id: a.id, name: 'changed' }));
  assert.equal(readProjects(c).projects[0].name, 'changed');
  assert.deepEqual(readProjects(c).projects[1], b);
  const original = readFileSync(file);
  const cli = fileURLToPath(new URL('../../app/diagnose-projects.mjs', import.meta.url));
  function diagnose(id, status) {
    const result = spawnSync(process.execPath, [cli, repo, id], { encoding: 'utf8' });
    assert.equal(result.status, status);
    assert.equal(result.stderr, '');
    assert.doesNotMatch(result.stdout, /private/);
    return JSON.parse(result.stdout);
  }
  assert.deepEqual(diagnose(a.id, 0), []);
  assert.deepEqual(
    diagnose(b.id, 1)
      .filter((x) => x.specId)
      .map((x) => x.collection),
    ['records', 'tasks'],
  );
  assert.deepEqual(readFileSync(file), original);
  for (const modify of [
    (p) => p.records[2].specIds.push('SPEC-a'),
    (p) => (p.tasks[0].specIds = ['SPEC-x']),
    (p) => (p.records[2].id = 'TASK-other'),
    (p) => p.records.push({ id: 'TASK-new', specIds: ['SPEC-a'] }),
  ]) {
    assert.throws(() => updateProjects(c, (d) => modify(d.projects[1])), /仕様ID/);
    assert.deepEqual(readFileSync(file), original);
  }
  const repaired = readProjects(c);
  const p = repaired.projects[1];
  p.records[2].specIds = ['SPEC-b'];
  p.tasks[0].specIds = ['SPEC-b'];
  write(repaired);
  assert.deepEqual(diagnose(b.id, 0), []);
  assert.deepEqual(readProjects(c), repaired);
  assert.throws(
    () => updateProjects(c, (d) => (d.projects[1].records[2].specIds = ['SPEC-a'])),
    /仕様ID/,
  );
  assert.deepEqual(readProjects(c), repaired);
  for (const modify of [
    (p) => (p.tasks = []),
    (p) => p.records.push(p.records[2]),
    (p) => (p.links = []),
    (p) => (p.plans[0].specIds = []),
  ]) {
    const copy = structuredClone(repaired);
    modify(copy.projects[1]);
    write(copy);
    assert.ok(diagnose(b.id, 1).length);
  }
  writeFileSync(file, original);
  assert.deepEqual(readProjects(c).projects[1], b);
});
