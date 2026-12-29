import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { context } from '../../app/integrations/git.mjs';
import { handle } from '../../app/server/projects.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { setup } from '../helpers/review.mjs';

test('別タブの往復、Git 再利用と初期化、解除を一度ずつ数え、旧候補を拒否する', (t) => {
  const { repo, aux, file } = setup(t);
  const c = context(repo);
  const post = (body, suffix = '') =>
    handle({ c, method: 'POST', url: new URL('http://localhost/api/projects' + suffix), body });
  const check = (revision, id) => {
    const db = readProjects(c);
    assert.equal(db.selectionRevision, revision);
    assert.equal(db.activeProjectId, id);
  };
  check(0, null);
  const create = (directory) =>
    post({ action: 'create', name: '案件', directory, selectionRevision: 99 }).activeProjectId;
  const a = create(repo);
  check(1, a);
  const preview = (directory, expectedProjectId) => ({
    ...post({ directory, expectedProjectId }, '/git-preview'),
    expectedProjectId,
  });
  const stale = preview(aux, a);
  const b = create(aux);
  check(2, b);
  post({ action: 'switch', id: a, selectionRevision: 0 });
  check(3, a);
  assert.throws(() => post({ ...stale, confirmInit: true }, '/git-select'), /作業対象/);
  assert.equal(existsSync(join(aux, '.git')), false);
  post({ action: 'switch', id: a });
  post({ action: 'update', id: a, name: '改名' });
  const other = join(aux, 'sub');
  mkdirSync(other);
  post({ action: 'update', id: b, directory: other });
  check(3, a);
  post({ ...preview(other, a), confirmInit: true }, '/git-select');
  check(4, b);
  post({ ...preview(repo, b), confirmInit: false }, '/git-select');
  check(5, a);
  post({ ...preview(repo, a), confirmInit: false }, '/git-select');
  post({ action: 'remove', id: b });
  check(5, a);
  assert.ok(existsSync(join(other, '.git')));
  post({ action: 'update', id: a, directory: aux });
  check(6, a);
  post({ ...preview(aux, a), confirmInit: true }, '/git-select');
  check(7, a);
  post({ action: 'remove', id: a });
  check(8, null);
  assert.ok(existsSync(join(aux, '.git')));
  assert.ok(existsSync(file));
});

test('旧登録簿は世代0。偽装、参照違反、上限超過時に保存内容を保護する', (t) => {
  const { repo } = setup(t);
  const c = context(repo);
  mkdirSync(c.dir, { recursive: true });
  const path = join(c.dir, 'projects.json');
  const old = {
    version: 1,
    root: c.root,
    activeProjectId: null,
    projects: [{ id: 'a', records: [], links: [] }],
  };
  const write = (value) => writeFileSync(path, JSON.stringify(value));
  write(old);
  assert.equal(readProjects(c).selectionRevision, 0);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), old);
  updateProjects(c, (db) => {
    db.selectionRevision = 123;
  });
  assert.equal(readProjects(c).selectionRevision, 0);
  const before = readFileSync(path);
  assert.throws(
    () =>
      updateProjects(c, (db) => {
        db.activeProjectId = 'a';
        db.projects[0].records.push({ id: 'TASK-a', specIds: ['SPEC-missing'] });
      }),
    /仕様ID/,
  );
  assert.deepEqual(readFileSync(path), before);
  for (const selectionRevision of [null, -1, 0.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    write({ ...old, selectionRevision });
    assert.throws(() => readProjects(c), /登録簿/);
  }
  write({ ...old, selectionRevision: Number.MAX_SAFE_INTEGER });
  const max = readFileSync(path);
  assert.throws(
    () =>
      updateProjects(c, (db) => {
        db.activeProjectId = 'a';
      }),
    /登録簿/,
  );
  assert.deepEqual(readFileSync(path), max);
});
