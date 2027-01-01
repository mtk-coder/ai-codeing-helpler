// Git は分岐元を記録しない。取得済みのコミットから親子を推定し、決められない場合は理由を残す。
// 線は第1親だけをたどったコミットの並び。起点は既定ブランチなど、ツリーの根にするブランチ。
// 取得が途中までのときは、残りの履歴がどのような形でも結果が変わらない場合だけ親を決める。
const shown = 50;
const day = 86400000;

// open は親を取得していない位置。手元にない親か、浅い履歴で親のないコミット。
// before はその位置より前にあるコミットの日時の上限。slack は時計のずれを見込む余裕。
function graph(commits, incomplete) {
  const nodes = new Map();
  for (const commit of commits)
    nodes.set(commit.sha, { sha: commit.sha, commit, index: nodes.size, parents: [] });
  const get = (sha) => {
    if (!nodes.has(sha))
      nodes.set(sha, { sha, commit: null, index: nodes.size, parents: [], open: true });
    return nodes.get(sha);
  };
  for (const { sha, parents } of commits) {
    const node = nodes.get(sha);
    node.parents = parents.map(get);
    node.open = incomplete && !parents.length;
    node.time = Date.parse(node.commit.date);
    if (node.open) node.before = node.time;
  }
  let slack = day;
  for (const node of nodes.values())
    for (const parent of node.parents) {
      if (parent.time > node.time) slack = Math.max(slack, day + parent.time - node.time);
      if (!parent.commit && !(parent.before <= node.time)) parent.before = node.time;
    }
  return { get, slack };
}

// seen は届くコミットの印、open はその先が分からない位置。
function reach(nodes) {
  const seen = [];
  const open = [];
  const stack = [...nodes];
  while (stack.length) {
    const node = stack.pop();
    if (seen[node.index]) continue;
    seen[node.index] = true;
    if (node.open) open.push(node);
    for (const parent of node.parents) stack.push(parent);
  }
  return { open, has: (node) => Boolean(seen[node.index]) };
}

// 第1親をたどり、stop に着くか履歴が切れるまでの並びを返す。
function walk(tip, stop) {
  const line = [];
  const mark = {};
  for (let node = tip; ; node = node.parents[0]) {
    if (stop?.has(node)) return { line, end: 'trunk' };
    // 応答が壊れて循環していても止まる。
    if (!node.commit || node.mark === mark) return { line, end: 'missing', open: node };
    node.mark = mark;
    line.push(node);
    if (!node.parents.length)
      return node.open ? { line, end: 'missing', open: node } : { line, end: 'root' };
  }
}

// trunk.assumed は、起点が既定ブランチと確かめられない理由。画面にそのまま渡す。
// trunk.extra は起点の追跡先の先端。手元の起点が古くても、取り込み済みの履歴を枝の分と数えない。
export function branchTree({ branches, commits, trunk = null, incomplete = false }) {
  const { get, slack } = graph(commits, incomplete);
  const root = trunk && branches.find((b) => b.id === trunk.id);
  const reached = new Map();
  const from = (node) => {
    if (!reached.has(node)) reached.set(node, reach([node]));
    return reached.get(node);
  };
  // 履歴は循環しないため、node から届く位置の先に node 自身が含まれることはない。
  // 届かない位置でも、そこより明らかに新しければ含まれないとみなす。
  const outside = (node, open) =>
    open.every((end) => node.time > end.before + slack || from(node).has(end));
  // base の履歴に node が含まれるか。取得範囲では確かめられない場合は null。
  function includes(base, node) {
    const { has, open } = from(base);
    return has(node) || (outside(node, open) ? false : null);
  }

  const trunks = (root ? [root, trunk.extra] : []).filter(Boolean).map(({ name, sha }) => {
    const node = get(sha);
    return { name, node, main: walk(node) };
  });
  const merged = reach(trunks.map((t) => t.node));
  const main = new Set(
    trunks.flatMap(({ main }) => [...main.line, ...(main.open ? [main.open] : [])]),
  );
  const mainOpen = trunks.flatMap((t) => t.main.open ?? []);

  // 同じコミットを指すブランチは、どれが分岐元かを決められないため1組にする。
  const units = new Map();
  for (const branch of branches) {
    if (branch === root || !branch.sha) continue;
    const unit = units.get(branch.sha) ?? { tip: get(branch.sha), members: [], named: [] };
    unit.members.push(branch);
    // HEAD 分離は位置だけを表し、他のブランチの分岐元にはしない。
    if (!branch.detached) unit.named.push(branch);
    units.set(branch.sha, unit);
  }
  for (const unit of units.values()) {
    unit.merged = merged.has(unit.tip);
    Object.assign(unit, walk(unit.tip, root && (unit.merged ? main : merged)));
    // 起点に着く直前のコミットが起点の外と分かれば、それより新しい側もすべて外にある。
    const last = unit.line.at(-1);
    unit.settled =
      unit.end !== 'missing' && (!last || outside(last, unit.merged ? mainOpen : merged.open));
    if (unit.named.length) for (const node of unit.line) (node.units ??= []).push(unit);
  }

  // 取得できていない部分で線に合流し、先端を取り込んでいる可能性があるブランチ。
  const cut = [...units.values()].filter((u) => !u.settled && u.named.length);
  function hidden(unit, line, seen) {
    const last = line.at(-1);
    return cut.some((other) => {
      if (seen.has(other) || includes(other.tip, unit.tip) === false) return false;
      other.whole ??= walk(other.tip);
      const { line: whole, open } = other.whole;
      if (open && !outside(last, [open])) return true;
      return whole.includes(last) && !whole.includes(unit.tip);
    });
  }

  const undecided = { from: null, unclear: [], settled: false };
  // 先端から順に他の線との合流点を調べ、向きが分かる最も近いブランチを分岐元とする。
  function resolve(unit) {
    const seen = new Set([unit]);
    const unclear = [];
    if (root && !unit.settled) return undecided;
    const found = (from, index, tip) => {
      const own = unit.line.slice(1, tip ? index : index + 1);
      if (own.length && hidden(unit, own, seen)) return undecided;
      // 起点がなく履歴も途中で切れていれば、その先に分岐元があるかもしれない。
      return {
        from,
        index,
        unclear,
        stacked: tip,
        settled: Boolean(from) || unit.end !== 'missing',
      };
    };
    for (const [index, node] of unit.line.entries()) {
      // 合流後は同じ並びになるため、数が増えた位置だけが新しい合流点になる。
      const others = node.units ?? [];
      if (others.length <= seen.size - (unit.named.length ? 0 : 1)) continue;
      const joined = others.filter((u) => !seen.has(u));
      for (const u of joined) seen.add(u);
      // 自分の先端を通る線は、自分より後に伸びた側。
      if (index === 0) continue;
      const tip = joined.find((u) => u.tip === node);
      if (tip) return found(tip, index, true);
      const merging = joined.map((u) => [u, includes(u.tip, unit.tip)]);
      if (merging.some(([, has]) => has === null)) return undecided;
      const into = merging.filter(([, has]) => has).map(([u]) => u);
      const from = into.find((u) => into.every((v) => v === u || v.line.includes(u.tip)));
      if (from) return found(from, index, false);
      unclear.push(...joined.filter((u) => !includes(unit.tip, u.tip)));
    }
    return found(null, unit.line.length, false);
  }
  for (const unit of units.values())
    Object.assign(unit, { index: unit.line.length }, resolve(unit));
  // 互いに取り込み合って循環するときは、取り込みによる向きを使わない。
  // 先をたどって決められないブランチに着くときも、循環の有無が分からないため決めない。
  const changes = [];
  for (const unit of units.values()) {
    if (!unit.from || unit.stacked) continue;
    const path = new Set();
    let end = unit;
    for (; end.from && !path.has(end); end = end.from) path.add(end);
    const index = unit.line.length;
    if (end === unit)
      changes.push([unit, { from: null, index, unclear: [...unit.unclear, unit.from] }]);
    else if (!end.from && !end.settled) changes.push([unit, { ...undecided, index }]);
  }
  for (const [unit, change] of changes) Object.assign(unit, change);

  const names = (list) => list.flatMap((u) => u.named.map((b) => b.name));
  const list = (line) => ({
    commits: line.slice(0, shown).map(({ commit: { sha, subject, date } }) => ({
      sha,
      subject,
      date,
    })),
    total: line.length,
    merges: line.some((node) => node.parents.length > 1),
  });
  return branches.map((branch) => {
    const { id, name } = branch;
    const node = { id, name, parent: null, reason: null, same: [], either: [], unclear: [] };
    node.into = null;
    if (!branch.sha) return { ...node, reason: 'empty', ...list([]) };
    if (branch === root) {
      const { line, end } = trunks[0].main;
      const same = units.get(branch.sha)?.named.map((b) => b.name) ?? [];
      const { assumed } = trunk;
      return {
        ...node,
        reason: 'trunk',
        ...(assumed && { assumed }),
        same,
        cut: end === 'missing',
        ...list(line),
      };
    }
    const unit = units.get(branch.sha);
    node.same = unit.named.filter((b) => b !== branch).map((b) => b.name);
    if (root?.sha === branch.sha) node.same.unshift(root.name);
    node.into = trunks.find((t) => from(t.node).has(unit.tip))?.name ?? null;
    // 分岐元の候補が1つに決まらないときは、その候補に共通する上位のブランチに置く。
    let base = unit;
    do base = base.from ?? base;
    while (base.from && base.named.length > 1);
    const many = base !== unit && base.named.length > 1;
    if (base !== unit && !many) node.parent = base.named[0].id;
    else if (!root) node.reason = 'no-trunk';
    else if (!base.settled) node.reason = 'range';
    else if (base.end === 'trunk') node.parent = root.id;
    else node.reason = 'unrelated';
    if (node.reason !== 'range') {
      if (unit.from?.named.length > 1) node.either = names([unit.from]);
      node.unclear = names(unit.unclear);
    }
    const line = unit.line.slice(0, unit.index);
    return { ...node, cut: !unit.from && unit.end === 'missing', ...list(line) };
  });
}
