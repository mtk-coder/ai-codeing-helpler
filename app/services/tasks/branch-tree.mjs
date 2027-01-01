// Git は分岐元を記録しない。取得済みのコミットから親子を推定し、決められない場合は理由を残す。
// 線は第1親だけをたどったコミットの並び。起点は既定ブランチなど、ツリーの根にするブランチ。
const shown = 50;

// trunk.extra は起点の追跡先の先端。手元の起点が古くても、取り込み済みの履歴を枝の分と数えない。
export function branchTree({ branches, commits, trunk = null, incomplete = false }) {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const root = trunk && branches.find((b) => b.id === trunk.id);

  // 手元にない親に着いたら complete を false にする。
  function reach(sha) {
    const seen = new Set();
    const stack = [sha];
    let complete = !incomplete;
    while (stack.length) {
      const next = stack.pop();
      if (seen.has(next)) continue;
      const commit = bySha.get(next);
      if (!commit) {
        complete = false;
        continue;
      }
      seen.add(next);
      stack.push(...commit.parents);
    }
    return { seen, complete };
  }
  function walk(sha, stop) {
    const line = [];
    const visited = new Set();
    for (let next = sha; ;) {
      if (stop?.has(next)) return { line, end: 'trunk' };
      const commit = bySha.get(next);
      if (!commit || visited.has(next)) return { line, end: 'missing' };
      visited.add(next);
      line.push(commit);
      // 浅い履歴の境界は、親のないコミットと区別できない。
      if (!commit.parents.length) return { line, end: incomplete ? 'missing' : 'root' };
      next = commit.parents[0];
    }
  }

  const trunks = root
    ? [{ name: root.name, sha: root.sha }, ...(trunk.extra ? [trunk.extra] : [])].map((t) => ({
        ...t,
        ...reach(t.sha),
      }))
    : [];
  const merged = new Set(trunks.flatMap((t) => [...t.seen]));
  const main = new Set(trunks.flatMap((t) => walk(t.sha).line.map((c) => c.sha)));
  const complete = trunks.length > 0 && trunks.every((t) => t.complete);

  // 同じコミットを指すブランチは、どれが分岐元かを決められないため1組にする。
  const units = new Map();
  for (const branch of branches) {
    if (branch === root || !branch.sha) continue;
    const unit = units.get(branch.sha) ?? { sha: branch.sha, members: [], named: [] };
    unit.members.push(branch);
    // HEAD 分離は位置だけを表し、他のブランチの分岐元にはしない。
    if (!branch.detached) unit.named.push(branch);
    units.set(branch.sha, unit);
  }
  const onLine = new Map();
  for (const unit of units.values()) {
    unit.merged = merged.has(unit.sha);
    Object.assign(unit, walk(unit.sha, root && (unit.merged ? main : merged)));
    if (!unit.named.length) continue;
    for (const { sha } of unit.line) {
      if (!onLine.has(sha)) onLine.set(sha, []);
      onLine.get(sha).push(unit);
    }
  }
  const contains = (unit, sha) => (unit.reach ??= reach(unit.sha).seen).has(sha);

  // 先端から順に他の線との合流点を調べ、向きが分かる最も近いブランチを分岐元とする。
  function resolve(unit) {
    const seen = new Set([unit]);
    const unclear = [];
    for (const [index, { sha }] of unit.line.entries()) {
      // 合流後は同じ並びになるため、数が増えた位置だけが新しい合流点になる。
      const others = onLine.get(sha) ?? [];
      if (others.length <= seen.size - (unit.named.length ? 0 : 1)) continue;
      const joined = others.filter((u) => !seen.has(u));
      for (const u of joined) seen.add(u);
      // 自分の先端を通る線は、自分より後に伸びた側。
      if (index === 0) continue;
      const tip = joined.find((u) => u.sha === sha);
      if (tip) return { from: tip, index, unclear };
      const merging = joined.filter((u) => contains(u, unit.sha));
      const from = merging.find((u) =>
        merging.every((v) => v === u || v.line.some((c) => c.sha === u.sha)),
      );
      if (from) return { from, index, unclear };
      unclear.push(...joined.filter((u) => !contains(unit, u.sha)));
    }
    return { from: null, index: unit.line.length, unclear };
  }
  for (const unit of units.values()) Object.assign(unit, resolve(unit));
  for (const unit of units.values()) {
    const path = new Set([unit]);
    for (let u = unit; u.from; u = u.from) {
      if (path.has(u.from)) {
        u.unclear.push(u.from);
        u.from = null;
        break;
      }
      path.add(u.from);
    }
  }

  const names = (list) => list.flatMap((u) => u.named.map((b) => b.name));
  const list = (line) => ({
    commits: line.slice(0, shown).map(({ sha, subject, date }) => ({ sha, subject, date })),
    total: line.length,
    merges: line.some((c) => c.parents.length > 1),
  });
  return branches.map((branch) => {
    const { id, name } = branch;
    const node = { id, name, parent: null, reason: null, same: [], either: [], unclear: [] };
    node.into = null;
    if (!branch.sha) return { ...node, reason: 'empty', ...list([]) };
    if (branch === root) {
      const { line, end } = walk(branch.sha);
      const same = units.get(branch.sha)?.named.map((b) => b.name) ?? [];
      return { ...node, reason: 'trunk', same, cut: end === 'missing', ...list(line) };
    }
    const unit = units.get(branch.sha);
    node.same = unit.named.filter((b) => b !== branch).map((b) => b.name);
    if (root?.sha === branch.sha) node.same.unshift(root.name);
    node.unclear = names(unit.unclear);
    node.into = trunks.find((t) => t.seen.has(branch.sha))?.name ?? null;
    let from = unit.from;
    if (from?.named.length > 1) node.either = names([from]);
    while (from && from.named.length > 1) from = from.from;
    // 分岐元の候補が1つに決まらないときは、その候補に共通する上位のブランチに置く。
    const top = (u) => (u.from ? top(u.from) : u);
    const base = top(unit);
    if (from) node.parent = from.named[0].id;
    else if (root && base.end === 'trunk') node.parent = root.id;
    else node.reason = !root ? 'no-trunk' : base.end === 'root' && complete ? 'unrelated' : 'range';
    const line = unit.line.slice(0, unit.index);
    return { ...node, cut: !unit.from && unit.end === 'missing', ...list(line) };
  });
}
