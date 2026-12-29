import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, setup } from '../../../helpers/review.mjs';
import { context } from '../../../../app/integrations/git.mjs';
import { change } from '../../../../app/services/projects/registry.mjs';
import {
  candidate,
  selectGit,
  selectedContext,
  selection,
} from '../../../../app/services/projects/git-selection.mjs';

test('明示選択のみ親を登録し、同じルートを再利用して設定を維持する', (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const db = { projects: [], activeProjectId: null };
  const sub = join(c.root, 'sub');
  mkdirSync(sub);
  change(db, { action: 'create', directory: sub, name: '子' });
  assert.equal(selection(c, db).gitRoot, null);
  const child = db.activeProjectId;
  const preview = () => candidate(db, { directory: sub, expectedProjectId: child });
  const input = { ...preview(), expectedProjectId: child, confirmInit: false };
  assert.equal(input.gitRoot, c.root);
  selectGit(db, input);
  const id = db.activeProjectId;
  const p = db.projects.at(-1);
  p.defaults.rules = ['a'];
  assert.throws(() => selectGit(db, input), /作業対象/);
  change(db, { action: 'switch', id: child });
  assert.throws(() => selectGit(db, input), /作業対象/);
  selectGit(db, { ...input, ...preview() });
  assert.equal(db.activeProjectId, id);
  assert.equal(db.projects.length, 2);
  assert.deepEqual(p.defaults.rules, ['a']);
  assert.equal(selectedContext(c, db, id, c.root).root, c.root);
  assert.throws(() => selectedContext(c, db, id, aux));
  assert.throws(() => selectedContext(c, db, child, c.root));
});

test('未管理を確定前に初期化せず、取消・別案件・壊れた管理領域を保護', (t) => {
  const { repo, aux } = setup(t);
  const db = { projects: [], activeProjectId: null };
  const directory = realpathSync(aux);
  const input = { ...candidate(db, { directory, expectedProjectId: '' }), expectedProjectId: '' };
  assert.equal(input.gitRoot, null);
  for (const confirmInit of [false, undefined, 'true', 1]) {
    assert.throws(() => selectGit(db, { ...input, confirmInit }), /初期化/);
  }
  change(db, { action: 'create', name: '別', directory: repo });
  assert.throws(() => selectGit(db, { ...input, confirmInit: true }), /作業対象/);
  assert.equal(existsSync(join(aux, '.git')), false);
  writeFileSync(join(aux, '.git'), 'broken');
  assert.throws(() => candidate(db, { directory, expectedProjectId: db.activeProjectId }));
});

test('末尾全角空白の兄弟を区別して初期化し、自動コミットもステージもしない', (t) => {
  const { aux } = setup(t);
  const db = { projects: [], activeProjectId: null };
  const plain = join(realpathSync(aux), 'sample');
  const directory = plain + '\u3000';
  mkdirSync(plain);
  mkdirSync(directory);
  writeFileSync(join(directory, 'note.txt'), 'sample');
  const input = { directory, expectedProjectId: '' };
  const target = candidate(db, input);
  assert.throws(() => selectGit(db, { ...target, ...input, directory: plain, confirmInit: true }));
  selectGit(db, { ...target, ...input, confirmInit: true });
  assert.equal(db.projects[0].directory, directory);
  assert.equal(existsSync(join(plain, '.git')), false);
  assert.equal(git(directory, 'ls-files'), '');
  assert.throws(() => git(directory, 'rev-parse', '--verify', 'HEAD'));
});
