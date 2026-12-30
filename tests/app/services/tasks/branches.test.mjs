import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schedule } from '../../../../app/services/tasks/branches.mjs';

const task = (id, ...dependsOn) => ({ id, title: id, dependsOn });
const tasks = [task('A'), task('B'), task('C', 'A', 'B'), task('D', 'C')];

test('独立、合流、後続を入力順に依存せず配置し、手動順序を優先して矛盾を検出', () => {
  const { rows } = schedule(tasks, [], []);
  assert.deepEqual(
    rows.map((r) => r.order),
    [1, 1, 2, 3],
  );
  assert.deepEqual(
    schedule(tasks.toReversed(), [], []).rows.map((r) => r.order),
    [3, 2, 1, 1],
  );
  rows[0].order = 4;
  rows[0].manual = ['order'];
  assert.deepEqual(
    schedule(tasks, rows, []).rows.map((r) => r.order),
    [4, 1, 5, 6],
  );
  rows[2].manual = ['order'];
  assert.match(schedule(tasks, rows, []).errors[0], /先行/);
  rows[0].extra = ['D'];
  assert.throws(() => schedule(tasks, rows, []), /循環/);
  rows[0].extra = ['E'];
  assert.throws(() => schedule(tasks, rows, []), /存在しない/);
});

test('前提不明や競合候補は後続も含め確認待ちにする', () => {
  const { rows } = schedule([{ ...tasks[0], stepId: 'step' }, ...tasks.slice(1)], [], [], true);
  assert.deepEqual(
    rows.map((r) => r.pending),
    [true, false, true, true],
  );
  rows[0].unknowns = ['不明'];
  rows[0].conflictTaskIds = ['B'];
  assert.ok(schedule(tasks, rows, []).rows.every((r) => r.pending));
  rows[0].confirmed = true;
  assert.ok(schedule(tasks, rows, []).rows.every((r) => !r.pending));
  assert.equal(schedule([{ id: 'unknown', title: '入力' }], [], []).rows[0].pending, true);
});

test('無効な Git 名、実名・仮名の大文字小文字や階層の衝突', () => {
  const { rows } = schedule(tasks, [], []);
  for (const name of [
    '',
    'a..b',
    'a@{b',
    'HEAD',
    '@',
    '-b',
    'a/',
    'a//b',
    'a.',
    'a.lock/b',
    'a/.b',
    'x y',
    'x\\y',
    'a[b',
    'x?',
    'x~',
    'a:b',
    'a^',
    'a*',
    'x\n',
    'あ'.repeat(86),
  ]) {
    rows[0].branchName = name;
    assert.match(schedule(tasks, rows, []).errors[0], /無効/, name);
  }
  for (const name of ['Main', 'main/sub', 'feature', 'TASK/b', 'task/b/sub', 'task']) {
    rows[0].branchName = name;
    assert.match(schedule(tasks, rows, ['main', 'feature/a']).errors[0], /衝突/, name);
  }
});
