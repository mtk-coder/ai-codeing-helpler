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
  assert.deepEqual([shallow.a.cut, shallow.main.cut], [true, true]);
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

// commits は新しい順。先端ごとに count 件、または先端から count 段だけを残す。
const reachable = (by, sha, seen = new Set()) => {
  const stack = [sha];
  while (stack.length) {
    const next = stack.pop();
    if (seen.has(next)) continue;
    seen.add(next);
    stack.push(...by.get(next).parents);
  }
  return seen;
};
function partial(commits, branches, count, shallow) {
  const by = new Map(commits.map((c) => [c.sha, c]));
  const keep = new Set();
  let level = branches.map((b) => b.sha);
  if (shallow)
    for (let i = 0; i < count; i++) {
      for (const sha of level) keep.add(sha);
      level = level.flatMap((sha) => by.get(sha).parents);
    }
  else
    for (const sha of level) {
      const seen = reachable(by, sha);
      for (const c of commits.filter((c) => seen.has(c.sha)).slice(0, count)) keep.add(c.sha);
    }
  const rows = commits.filter((c) => keep.has(c.sha));
  if (!shallow) return { commits: rows };
  // git は浅い履歴の境界を、親のないコミットとして返す。
  const edge = (c) => c.parents.some((sha) => !keep.has(sha));
  return {
    commits: rows.map((c) => (edge(c) ? { ...c, parents: [] } : c)),
    incomplete: rows.some(edge),
  };
}
const at = (minute) => new Date(1.7e12 + minute * 60000).toISOString();

test('取得範囲より古い位置で止まったブランチを、起点から分かれたブランチの親にしない', () => {
  const commits = Array.from({ length: 120 }, (_, i) => ({
    sha: 'm' + (i + 1),
    parents: i ? ['m' + i] : [],
    subject: '',
    date: null,
  }));
  commits.splice(9, 0, { sha: 'f1', parents: ['m9'], subject: '', date: null });
  commits.reverse();
  const branches = Object.entries({ main: 'm120', release: 'm5', feat: 'f1' }).map(
    ([name, sha]) => ({ id: name, name, sha }),
  );
  const read = (data) =>
    Object.fromEntries(
      branchTree({ branches, trunk: { id: 'main' }, ...data }).map((n) => [n.id, n]),
    );
  const full = read({ commits });
  assert.deepEqual([full.release.parent, full.feat.parent, full.feat.total], ['main', 'main', 1]);
  for (const shallow of [false, true]) {
    const { release, feat } = read(partial(commits, branches, 100, shallow));
    for (const node of [release, feat])
      assert.deepEqual([node.parent, node.reason, node.unclear], [null, 'range', []]);
  }
});

test('未取得でも同じコミットを親に持つと分かれば、そこで分かれたと決める', () => {
  const { a } = build(['m3:m2', 'a1:m2'], { main: 'm3', a: 'a1' });
  assert.deepEqual([a.parent, a.reason, a.shas], ['main', null, ['a1']]);
  const other = build(['m3:m2', 'a1:m1'], { main: 'm3', a: 'a1' });
  assert.deepEqual([other.a.parent, other.a.reason], [null, 'range']);
});

test('取得できていない履歴で取り込まれた可能性があるブランチは、起点の子と断定しない', () => {
  const tips = { main: 'm3', b: 'b2', p: 'p2' };
  const line = [...base, 'b2:b1', 'b1:m1'];
  for (const [rest, lost] of [
    // p が b の途中から分かれたことも、b を取り込んだことも取得範囲にない。
    [['p2:p1'], 'p1:b1 b2'],
    // 分かれた位置は分かるが、b を取り込んだことは取得範囲にない。
    [['p2:p1', 'p1:b1 x'], 'x:b2'],
  ]) {
    assert.equal(build([...line, ...rest, lost], tips).b.parent, 'p');
    const { b } = build([...line, ...rest], tips);
    assert.deepEqual([b.parent, b.reason], [null, 'range']);
  }
});

test('途中までの取得で決めた親子と件数は、全履歴の結果と必ず一致する', () => {
  let seed = 1;
  const pick = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  const count = { decided: 0, undecided: 0 };
  for (let round = 0; round < 1500; round++) {
    const commits = [];
    const tips = {};
    let minute = 0;
    const add = (...parents) => {
      minute += pick(3000);
      // 1日未満の時計のずれと、日時がない応答も混ぜる。
      const date = round % 3 ? at(minute - (pick(8) ? 0 : pick(1440))) : null;
      commits.unshift({ sha: 'c' + commits.length, parents, subject: '', date });
      return commits[0].sha;
    };
    tips.main = add();
    for (let step = 0; step < 8 + pick(30); step++) {
      const names = Object.keys(tips);
      const [a, b] = [names[pick(names.length)], names[pick(names.length)]];
      const kind = pick(12);
      if (kind < 6) tips[a] = add(tips[a]);
      else if (kind < 8 && names.length < 8) tips['b' + names.length] = tips[a];
      else if (kind < 10 && a !== b) tips[a] = add(tips[a], tips[b]);
      else if (kind === 10) tips[a] = tips[b];
      else if (names.length < 8) tips['b' + names.length] = add();
    }
    const branches = Object.entries(tips).map(([name, sha]) => ({ id: name, name, sha }));
    const trunk = round % 7 ? { id: 'main' } : null;
    const full = branchTree({ branches, commits, trunk });
    for (const shallow of [false, true]) {
      const part = branchTree({
        branches,
        trunk,
        ...partial(commits, branches, 2 + pick(12), shallow),
      });
      for (const [i, node] of part.entries()) {
        if (['trunk', 'range', 'no-trunk'].includes(node.reason)) {
          if (node.reason !== 'trunk') count.undecided++;
          continue;
        }
        count.decided++;
        const pair = (n) => [n.parent, n.reason, n.total, n.either];
        assert.deepEqual(pair(node), pair(full[i]), round + ' ' + node.id);
      }
    }
  }
  // 確かめられる親子まで伏せていないこと。
  assert.ok(count.decided > count.undecided, JSON.stringify(count));
});

test('履歴が切れた古いブランチがあっても、最近のブランチの親子は決める', () => {
  const commits = [];
  const add = (...parents) => {
    const sha = 'c' + commits.length;
    commits.unshift({ sha, parents, subject: '', date: at(commits.length * 180) });
    return sha;
  };
  let main = add();
  const tips = {};
  for (let i = 0; i < 300; i++) {
    main = add(main);
    if (i === 130) tips.old = add(add(main));
    if (i === 280) tips.recent = add(add(add(main)));
    if (i === 285) tips.child = add(add(tips.recent));
  }
  tips.main = main;
  const branches = Object.entries(tips).map(([name, sha]) => ({ id: name, name, sha }));
  const nodes = branchTree({ branches, trunk: { id: 'main' }, ...partial(commits, branches, 100) });
  const { old, recent, child } = Object.fromEntries(nodes.map((n) => [n.id, n]));
  assert.equal(old.reason, 'range');
  assert.deepEqual([recent.parent, recent.total], ['main', 3]);
  assert.deepEqual([child.parent, child.total], ['recent', 2]);
});
