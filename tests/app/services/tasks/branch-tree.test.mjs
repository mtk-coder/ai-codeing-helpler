import { test } from 'node:test';
import assert from 'node:assert/strict';
import { branchTree } from '../../../../app/services/tasks/branch-tree.mjs';

// 'c: a b' はコミット c の第1親が a、第2親が b であることを表す。
function build(log, tips, options = {}) {
  const commits = log.map((row) => {
    const [sha, parents = ''] = row.split(':');
    return { sha, parents: parents.split(' ').filter(Boolean), subject: '件名 ' + sha, date: null };
  });
  const branches = Object.entries(tips).map(([name, sha]) => ({
    id: name,
    name,
    sha,
    detached: name === 'HEAD',
  }));
  const trunk = Object.hasOwn(tips, 'main') ? { id: 'main', extra: options.extra } : null;
  const nodes = branchTree({ branches, commits, trunk, ...options });
  return Object.fromEntries(
    nodes.map((n) => [n.name, { ...n, shas: n.commits.map((c) => c.sha) }]),
  );
}
const base = ['m3:m2', 'm2:m1', 'm1:'];

test('分岐後に起点が進んでも、分かれた後のコミットだけを子に出す', () => {
  const tree = build([...base, 'a2:a1', 'a1:m1'], { main: 'm3', a: 'a2' });
  assert.equal(tree.main.reason, 'trunk');
  assert.deepEqual(tree.main.shas, ['m3', 'm2', 'm1']);
  assert.equal(tree.a.parent, 'main');
  assert.deepEqual(tree.a.shas, ['a2', 'a1']);
  assert.equal(tree.a.into, null);
});

test('先端から伸びたブランチは、起点ではなく最も近いブランチの子にする', () => {
  const tree = build([...base, 'a1:m1', 'b1:a1', 'c1:b1'], {
    main: 'm3',
    a: 'a1',
    b: 'b1',
    c: 'c1',
  });
  assert.deepEqual([tree.a.parent, tree.b.parent, tree.c.parent], ['main', 'a', 'b']);
  assert.deepEqual(tree.c.shas, ['c1']);
});

test('途中まで同じ履歴で両方が伸びた場合は、互いを親にせず決められないと示す', () => {
  const tree = build([...base, 'x:m1', 'a1:x', 'b1:x'], { main: 'm3', a: 'a1', b: 'b1' });
  for (const [name, other] of [
    ['a', 'b'],
    ['b', 'a'],
  ]) {
    assert.equal(tree[name].parent, 'main');
    assert.deepEqual(tree[name].unclear, [other]);
  }
  assert.deepEqual(tree.a.shas, ['a1', 'x']);
});

test('取り込んだ側が分かる場合は、起点以外でも取り込んだブランチの子にする', () => {
  const tree = build([...base, 'd1:m1', 'f1:d1', 'd2:d1', 'd3:d2 f1'], {
    main: 'm3',
    develop: 'd3',
    feature: 'f1',
  });
  assert.equal(tree.feature.parent, 'develop');
  assert.deepEqual(tree.feature.shas, ['f1']);
  assert.equal(tree.develop.parent, 'main');
  assert.deepEqual(tree.develop.unclear, []);
  assert.equal(tree.develop.merges, true);
  assert.deepEqual(tree.develop.shas, ['d3', 'd2', 'd1']);
});

test('起点に取り込み済みのブランチも、第1親の並びから分かれた後の分を示す', () => {
  const tree = build(['m3:m2 a2', 'm2:m1', 'm1:', 'a2:a1', 'a1:m1'], {
    main: 'm3',
    a: 'a2',
    old: 'm2',
  });
  assert.equal(tree.a.parent, 'main');
  assert.equal(tree.a.into, 'main');
  assert.deepEqual(tree.a.shas, ['a2', 'a1']);
  // 早送りで取り込んだ場合や未着手の場合は、起点の並びの途中を指す。
  assert.equal(tree.old.into, 'main');
  assert.equal(tree.old.total, 0);
});

test('同じコミットを指すブランチを親子にせず、その先は共通の上位に置く', () => {
  const tree = build([...base, 'a1:m1', 'c1:a1'], {
    main: 'm3',
    fresh: 'm3',
    a: 'a1',
    b: 'a1',
    c: 'c1',
  });
  assert.deepEqual([tree.a.parent, tree.b.parent, tree.c.parent], ['main', 'main', 'main']);
  assert.deepEqual([tree.a.same, tree.b.same], [['b'], ['a']]);
  assert.deepEqual(tree.c.either, ['a', 'b']);
  assert.deepEqual(tree.c.shas, ['c1']);
  assert.deepEqual(tree.fresh.same, ['main']);
  assert.deepEqual(tree.main.same, ['fresh']);
  assert.equal(tree.fresh.total, 0);
});

test('共通の履歴がないブランチと、範囲外で分岐したブランチを区別する', () => {
  const tree = build([...base, 'o2:o1', 'o1:'], { main: 'm3', orphan: 'o2' });
  assert.equal(tree.orphan.parent, null);
  assert.equal(tree.orphan.reason, 'unrelated');

  const cut = build(['m3:m2', 'a1:m1', 'o1:'], { main: 'm3', a: 'a1', o: 'o1', lost: 'zz' });
  for (const name of ['a', 'o', 'lost']) {
    assert.equal(cut[name].parent, null);
    assert.equal(cut[name].reason, 'range');
  }
  assert.equal(cut.a.cut, true);
  assert.deepEqual(cut.a.shas, ['a1']);
  assert.equal(cut.lost.total, 0);

  // 浅い履歴では、境界のコミットにも親がない。
  const shallow = build(['m3:', 'a1:'], { main: 'm3', a: 'a1' }, { incomplete: true });
  assert.equal(shallow.a.reason, 'range');
});

test('古い起点より追跡先が進んでいても、取り込み済みの履歴を枝の分に数えない', () => {
  const extra = { name: 'origin/main', sha: 'm3' };
  const tree = build([...base, 'a1:m3'], { main: 'm1', a: 'a1', done: 'm2' }, { extra });
  assert.equal(tree.a.parent, 'main');
  assert.deepEqual(tree.a.shas, ['a1']);
  assert.equal(tree.done.into, 'origin/main');
  assert.deepEqual(tree.main.shas, ['m1']);
});

test('起点がない・コミットがない・HEAD 分離を、分岐元として扱わない', () => {
  const tree = build(['a2:a1', 'a1:', 'b1:a2'], { a: 'a2', b: 'b1' });
  assert.equal(tree.a.reason, 'no-trunk');
  assert.equal(tree.b.parent, 'a');
  assert.equal(build([], { main: null }).main.reason, 'empty');

  const head = build([...base, 'h1:m3', 'a1:h1'], { main: 'm3', HEAD: 'h1', a: 'a1' });
  assert.equal(head.HEAD.parent, 'main');
  assert.equal(head.a.parent, 'main');
  assert.deepEqual(head.a.either, []);
  const same = build([...base, 'a1:m3'], { main: 'm3', HEAD: 'a1', a: 'a1' });
  assert.deepEqual(same.HEAD.same, ['a']);
  assert.deepEqual(same.a.same, []);
});

test('送る件数を区切り、合計を残す', () => {
  const log = Array.from(
    { length: 80 },
    (_, i) => 'a' + (80 - i) + ':' + (i === 79 ? 'm3' : 'a' + (79 - i)),
  );
  const { a } = build([...base, ...log], { main: 'm3', a: 'a80' });
  assert.equal(a.commits.length, 50);
  assert.equal(a.total, 80);
  assert.equal(a.shas[0], 'a80');
});
