import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, setup } from '../../../helpers/review.mjs';
import { describeLink, history, tips } from '../../../../app/services/tasks/local-tree.mjs';
import { execFileSync } from 'node:child_process';

test('空・同一先端・別worktree・HEAD分離とシンボリック参照を区別', (t) => {
  const { repo, aux } = setup(t);
  git(aux, 'init', '-q');
  assert.equal(tips(aux).head, null);
  assert.deepEqual(history(aux, tips(aux)).commits, []);
  git(repo, 'branch', 'side');
  for (const remote of ['one', 'two'])
    git(repo, 'update-ref', 'refs/remotes/' + remote + '/main', 'HEAD');
  git(repo, 'symbolic-ref', 'refs/remotes/one/HEAD', 'refs/remotes/one/main');
  const other = join(aux, 'work');
  git(repo, 'worktree', 'add', '-q', other, 'side');
  const state = tips(other);
  assert.equal(state.current, 'refs/heads/side');
  assert.notEqual(tips(repo).current, state.current);
  assert.equal(state.branches.length, 4);
  assert.equal(history(other, state).commits.length, 1);
  git(other, 'switch', '--detach', '-q');
  assert.deepEqual(tips(other), { ...state, current: null });
});

test('不足オブジェクトをpromisorから暗黙取得せず参照とindexを維持', (t) => {
  const { repo, aux } = setup(t);
  git(aux, 'init', '-q');
  git(aux, 'fetch', '-q', repo, 'HEAD');
  const index = join(repo, '.git', 'index');
  const before = readFileSync(index);
  git(repo, 'remote', 'add', 'origin', aux);
  git(repo, 'config', 'remote.origin.promisor', 'true');
  const { head } = tips(repo);
  const file = join(repo, '.git', 'objects', head.slice(0, 2), head.slice(2));
  unlinkSync(file);
  assert.equal(history(repo, tips(repo)).unavailable, true);
  assert.equal(existsSync(file), false);
  assert.deepEqual(readFileSync(index), before);
  assert.equal(tips(repo).head, head);
});

test('浅い履歴に境界を示す', (t) => {
  const { repo } = setup(t);
  writeFileSync(join(repo, '.git', 'shallow'), tips(repo).head + '\n');
  assert.equal(history(repo, tips(repo)).shallow, true);
});

test('上限の直後に続く親を消さず、表示範囲外の先端も保持', (t) => {
  const { repo } = setup(t);
  const commits = Array.from({ length: 201 }, (_, i) =>
    [
      'commit refs/heads/long',
      'committer Test <test@example.test> ' + (1700000000 + i) + ' +0000',
      'data 1',
      'x',
      '',
    ].join('\n'),
  ).join('\n');
  execFileSync('git', ['-C', repo, 'fast-import', '--quiet'], { input: commits + '\ndone\n' });
  const refs = tips(repo);
  const log = history(repo, refs);
  assert.equal(log.truncated, true);
  assert.equal(log.commits.length, 200);
  assert.equal(log.commits.at(-1).parents.length, 1);
  assert.equal(refs.branches.length, 2);
});

test('reflog なしは保存点だけを表示し、別系統と同一パスの別 Git では明示確認を求める', (t) => {
  const { repo } = setup(t);
  const state = { revision: 'test', worktree: 'work' };
  const [branch] = tips(repo).branches;
  const link = { ...branch, gitRoot: repo, worktree: 'work', taskId: 'a' };
  const describe = (saved, now) => describeLink(saved, now, state, 1).state;
  assert.equal(
    describe({ ...link, generation: null }, { ...branch, generation: null }),
    'snapshot',
  );
  assert.equal(describe({ ...link, worktree: 'other' }, branch), 'uncertain');
  const other = git(
    repo,
    '-c',
    'user.name=test',
    '-c',
    'user.email=test@example.test',
    'commit-tree',
    'HEAD^{tree}',
    '-m',
    '別系統',
  ).trim();
  git(repo, 'update-ref', branch.ref, other);
  const [moved] = tips(repo).branches;
  assert.equal(moved.generation, branch.generation);
  assert.equal(describe(link, moved), 'uncertain');
  assert.equal(
    describe({ ...link, generation: null }, { ...moved, generation: null }),
    'uncertain',
  );
});
