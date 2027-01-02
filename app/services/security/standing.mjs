import { isDeepStrictEqual } from 'node:util';
import { changeMoved, inspectionContext, needsRecheck } from './recheck.mjs';

export function owned(project, rows = []) {
  return rows.filter(
    (row) =>
      row &&
      !row.deleted &&
      !row.deletedAt &&
      (!Object.hasOwn(row, 'projectId') || row.projectId === project.id),
  );
}

// 本文は残さず、検査したパスと行の範囲だけを返す。
export function scannedRanges(blocks) {
  return blocks.map(({ path, startLine, code }) => ({
    path,
    startLine,
    endLine: startLine + code.replace(/(?:\r\n?|\n)$/, '').split(/\r\n?|\n/).length - 1,
  }));
}

const complete = (row) => !!row.table?.id && !!row.changeDigest && Array.isArray(row.findings);

// 新しい検査が、以前の結果を置き換えられるか。検知はブロック内の前後の行に左右されるため、
// 以前の1ブロックの範囲全体を、新しい1ブロックが含む場合だけ検査し直したとみなす。
// 要再確認の結果は、指摘のなかった範囲も含めてすべて必要とする。
function covers(later, row, stale) {
  if (!Array.isArray(row.scanned) || !Array.isArray(later.scanned)) return false;
  const around = ({ path, line }) =>
    row.scanned.filter((s) => s.path === path && s.startLine <= line && line <= s.endLine);
  const needed = new Set(stale ? row.scanned : []);
  for (const finding of row.findings) {
    const ranges = around(finding);
    if (!ranges.length || !later.table.items.includes(finding.item)) return false;
    for (const range of ranges) needed.add(range);
  }
  return [...needed].every((range) =>
    later.scanned.some(
      (s) =>
        s.path === range.path && s.startLine <= range.startLine && range.endLine <= s.endLine,
    ),
  );
}

// 確認した時点の変更案と観点表。どちらかが変われば確認は無効になる。
export function confirmation(change, table) {
  return {
    confirmedAt: new Date().toISOString(),
    changeDigest: change.digest,
    specIds: [...change.specIds],
    context: inspectionContext(change),
    items: table ? [...table.items] : null,
  };
}

// 再提案で置き換えられた変更案から、いま有効な変更案までの ID を順に返す。
function lineages(records) {
  const next = new Map();
  const paths = new Map();
  for (const row of records.toReversed()) {
    if (!row.id.startsWith('CHANGE-')) continue;
    const replaced = row.status === 'superseded';
    const rest = (replaced && row.taskId && next.get(row.taskId)) || [];
    paths.set(row.id, replaced && !rest.length ? [] : [row.id, ...rest]);
    if (row.taskId) next.set(row.taskId, paths.get(row.id));
  }
  return paths;
}

const unique = (rows) => [...new Set(rows.map((row) => row.path))];

// 工程完了チェックとセキュリティ画面が同じ判定を使う。
// excluded: 対象外の変更案、covered: 以後の検査で置き換え済み、confirmed: 人が確認済み、
// carried: 再提案前の変更案に残る指摘、stale: 要再確認、found: 指摘候補あり、ok: 指摘候補なし
// change には、再提案前の結果でも、いま有効な変更案を返す。
export function standings(project) {
  const records = owned(project, project.records);
  const changes = new Map(records.map((r) => [r.id, r]));
  const paths = lineages(records);
  const tables = new Map(owned(project, project.security?.tables).map((t) => [t.id, t]));
  const cache = new Map();
  const groups = new Map();
  // 再提案の直前まで有効だった内容で、行番号を比べられるかを調べる。
  const before = new Map();
  for (const [id, row] of changes)
    before.set(id, row.status === 'superseded' ? { ...row, status: 'proposed' } : row);
  const rows = owned(project, project.security?.results).map((result) => {
    const path = paths.get(result.changeId) ?? [];
    const change = changes.get(path.at(-1));
    const table = tables.get(result.table?.id);
    const valid = complete(result);
    const row = {
      result,
      path,
      change,
      table,
      valid,
      carried: path.length > 1,
      stale: !valid || needsRecheck(result, changes.get(result.changeId), table, cache),
      kept: valid && !changeMoved(result, before.get(result.changeId), cache),
    };
    const key = result.table?.id;
    if (!groups.has(key)) groups.set(key, []);
    row.index = groups.get(key).push(row) - 1;
    row.group = groups.get(key);
    return row;
  });
  const newest = new Set(
    new Map(
      rows.map((row) => [JSON.stringify([row.result.changeId, row.result.table?.id]), row]),
    ).values(),
  );
  // 差分が同じか、同じ変更案で承認だけが進んだ場合に限り、行番号を比べられる。
  const replaced = (row) =>
    row.valid &&
    row.group.slice(row.index + 1).some(
      (later) =>
        later.valid &&
        row.path.includes(later.result.changeId) &&
        (later.result.changeDigest === row.result.changeDigest ||
          (later.result.changeId === row.result.changeId && later.kept && row.kept)) &&
        covers(later.result, row.result, !row.carried && row.stale),
    );
  const fresh = (row) =>
    rows.filter(
      (other) =>
        !other.stale &&
        other.result.changeId === row.change.id &&
        (!row.table || other.table === row.table),
    );
  return rows.map((row) => {
    const { result, change, table, stale, carried } = row;
    const saved = result.confirmation;
    const judged = { result, change, latest: !carried && newest.has(row), confirmable: false };
    const found = !Array.isArray(result.findings) || result.findings.length > 0;
    // 新しい変更案は別に検査が必要なため、再提案前の結果は指摘が残るものだけを引き継ぐ。
    if (!change || (carried && !found)) return { ...judged, standing: 'excluded' };
    if (replaced(row)) return { ...judged, standing: 'covered' };
    if (
      saved &&
      !changeMoved(saved, change, cache) &&
      isDeepStrictEqual(saved.items, table?.items ?? null)
    )
      return { ...judged, standing: 'confirmed' };
    if (!carried && !stale)
      return { ...judged, standing: found ? 'found' : 'ok', confirmable: found, unchecked: [] };
    // 今の内容を一度も検査しないまま、以前の結果だけを確認済みにはできない。
    // 対象のファイルを検査していない場合は、利用者に示して了承を得るために返す。
    const scans = fresh(row);
    const done = new Set(scans.flatMap((other) => unique(other.result.scanned ?? [])));
    const findings = Array.isArray(result.findings) ? result.findings : [];
    const wanted = unique(findings.length ? findings : (result.scanned ?? []));
    return {
      ...judged,
      standing: carried ? 'carried' : 'stale',
      confirmable: scans.length > 0,
      unchecked: wanted.filter((path) => !done.has(path)),
    };
  });
}
