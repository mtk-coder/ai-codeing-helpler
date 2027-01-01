import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, setup } from '../../../helpers/review.mjs';
import {
  describeLink,
  history,
  localTrees,
  tips,
} from '../../../../app/services/tasks/local-tree.mjs';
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
  const log = history(repo, refs, 200);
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

test('ローカルとリモートを分け、既定ブランチと追跡先から分岐後だけを示す', (t) => {
  const { repo, aux } = setup(t);
  const run = (...args) =>
    git(repo, '-c', 'user.name=test', '-c', 'user.email=test@example.test', ...args);
  const ref = (rows) => Object.fromEntries(rows.map((n) => [n.name, n]));
  const read = (dir) => {
    const refs = tips(dir);
    return localTrees(refs, history(dir, refs));
  };
  run('branch', '-M', 'trunk');
  run('commit', '--allow-empty', '-qm', '手元にない更新');
  run('update-ref', 'refs/remotes/origin/trunk', 'HEAD');
  run('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  run('config', 'branch.trunk.remote', 'origin');
  run('config', 'branch.trunk.merge', 'refs/heads/trunk');
  run('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  run('switch', '-qc', 'feat/a');
  run('branch', '-f', 'trunk', 'HEAD~1');
  run('commit', '--allow-empty', '-qm', '入力を検証');
  const { local, remote } = read(repo);
  const rows = ref(local);
  assert.equal(rows.trunk.reason, 'trunk');
  assert.equal(rows['feat/a'].parent, 'refs/heads/trunk');
  assert.deepEqual(
    rows['feat/a'].commits.map((c) => c.subject),
    ['入力を検証'],
  );
  assert.match(rows['feat/a'].commits[0].date, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(
    remote.map((n) => [n.name, n.reason]),
    [['origin/trunk', 'trunk']],
  );
  run('switch', '-q', '--detach');
  const head = ref(read(repo).local)['(HEAD 分離)'];
  assert.deepEqual(head.same, ['feat/a']);
  git(aux, 'init', '-q', '-b', 'main');
  const [empty] = read(aux).local;
  assert.deepEqual([empty.name, empty.reason], ['main', 'empty']);
});

test('既定のブランチが手元にない・記録がない場合は、名前から選んだ起点にその印を残す', () => {
  const row = (ref) => ({ ref, sha: 'a', upstream: '' });
  const read = (branches, remoteHeads) => {
    const { local, remote } = localTrees(
      { branches: branches.map(row), current: 'refs/heads/main', head: 'a', remoteHeads },
      { commits: [{ sha: 'a', parents: [], subject: '', date: null }], shallow: false },
    );
    return [...local, ...remote]
      .filter((n) => n.reason === 'trunk')
      .map((n) => [n.name, n.assumed]);
  };
  const main = ['refs/heads/main', 'refs/remotes/origin/main'];
  const develop = 'refs/remotes/origin/develop';
  assert.deepEqual(read([...main, develop], { origin: develop }), [
    ['main', { head: 'develop' }],
    ['origin/develop', undefined],
  ]);
  assert.deepEqual(read(main, { origin: develop }), [
    ['main', { head: 'develop' }],
    ['origin/main', { head: 'develop' }],
  ]);
  assert.deepEqual(read(main, { origin: main[1] }), [
    ['main', undefined],
    ['origin/main', undefined],
  ]);
  assert.deepEqual(read(main, {}), [
    ['main', { head: null }],
    ['origin/main', { head: null }],
  ]);
});
