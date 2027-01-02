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

// 新しい検査が、以前の指摘の場所と項目をすべて検査したときだけ以前の結果を置き換える。
// 要再確認の結果は、指摘のなかったファイルも今の版で検査し直すまで残す。
function covers(later, row, stale) {
  if (!Array.isArray(row.scanned) || !Array.isArray(later.scanned) || !complete(later))
    return false;
  const inspected = ({ path, line, item }) =>
    later.table.items.includes(item) &&
    later.scanned.some((s) => s.path === path && s.startLine <= line && line <= s.endLine);
  return (
    row.findings.every(inspected) &&
    (!stale || row.scanned.every(({ path }) => later.scanned.some((s) => s.path === path)))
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

// 工程完了チェックとセキュリティ画面が同じ判定を使う。
// excluded: 対象外の変更案、covered: 以後の検査で置き換え済み、confirmed: 人が確認済み、
// stale: 要再確認、found: 指摘候補あり、ok: 指摘候補なし
export function standings(project) {
  const changes = new Map(
    owned(project, project.records)
      .filter((r) => r.id.startsWith('CHANGE-') && r.status !== 'superseded')
      .map((r) => [r.id, r]),
  );
  const tables = new Map(owned(project, project.security?.tables).map((t) => [t.id, t]));
  const cache = new Map();
  const groups = new Map();
  const rows = owned(project, project.security?.results).map((result) => {
    const change = changes.get(result.changeId);
    const table = tables.get(result.table?.id);
    const row = {
      result,
      change,
      table,
      stale: !complete(result) || needsRecheck(result, change, table, cache),
      latest: false,
    };
    const key = JSON.stringify([result.changeId, result.table?.id]);
    if (!groups.has(key)) groups.set(key, []);
    row.index = groups.get(key).push(row) - 1;
    row.group = groups.get(key);
    return row;
  });
  for (const group of groups.values()) group.at(-1).latest = true;
  const fresh = (row) =>
    rows.some(
      (other) =>
        !other.stale &&
        other.change === row.change &&
        (!row.table || other.table === row.table),
    );
  return rows.map((row) => {
    const { result, change, table, stale, latest, index, group } = row;
    const saved = result.confirmation;
    let standing;
    if (!change) standing = 'excluded';
    else if (
      complete(result) &&
      group.slice(index + 1).some((later) => covers(later.result, result, stale))
    )
      standing = 'covered';
    else if (
      saved &&
      !changeMoved(saved, change, cache) &&
      isDeepStrictEqual(saved.items, table?.items ?? null)
    )
      standing = 'confirmed';
    else if (stale) standing = 'stale';
    else standing = result.findings.length ? 'found' : 'ok';
    return {
      result,
      standing,
      latest,
      // 今の内容を一度も検査しないまま、古い結果だけを確認済みにはできない。
      confirmable: standing === 'found' || (standing === 'stale' && fresh(row)),
    };
  });
}
