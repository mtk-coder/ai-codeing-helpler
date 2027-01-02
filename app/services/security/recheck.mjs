import { digest } from '../../core/patch.mjs';
import { isDeepStrictEqual } from 'node:util';

function key(file, range) {
  return digest(JSON.stringify([file, range.replace(/^@@ -\d+/, '@@ -')]));
}

// 部分承認で変わる入力行番号と index 行を除き、出力位置と本文を照合する。
// Git の差分やコード本文は検出記録に複製しない。
function pendingParts(patch) {
  const parts = [];
  for (const file of patch.split(/(?=^diff --git )/m)) {
    const [header, ...hunks] = file.split(/(?=^@@ -)/m);
    const path = header.split('\n', 1)[0];
    if (!hunks.length || /^(?:---|\+\+\+) \/dev\/null$/m.test(header)) {
      parts.push([key(path, 'ファイル全体'), digest(file)]);
      continue;
    }
    const prefix = header.replace(/^index .*\n/m, '');
    for (const hunk of hunks) {
      const range = hunk.match(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/)?.[0];
      if (!range) return;
      parts.push([key(path, range), digest(prefix + hunk.replace(/^@@ -\d+/, '@@ -'))]);
    }
  }
  return parts;
}

export function inspectionContext(change) {
  const { taskId, stepId, planId, instructionId, instruction, checklistId, checklist, impact } =
    change;
  const conditions = digest(
    JSON.stringify([
      taskId,
      stepId,
      planId,
      instructionId,
      instruction,
      checklistId,
      checklist,
      impact?.id,
    ]),
  );
  const context = { conditions };
  if (typeof change.patch === 'string' && Array.isArray(change.approvals)) {
    context.approvalCount = change.approvals.length;
    context.parts = pendingParts(change.patch);
  }
  return context;
}

function onlyApprovals(result, change, current) {
  const saved = result.context;
  if (!saved?.parts || !current.parts || current.approvalCount <= saved.approvalCount) return false;
  const added = change.approvals.slice(saved.approvalCount);
  if (added[0]?.digest !== result.changeDigest) return false;
  // 全承認では最後に適用した差分がそのまま CHANGE に残る。
  if (change.status === 'applied' && added.pop()?.digest !== change.digest) return false;
  if (!added.length || (change.status !== 'proposed' && change.status !== 'applied')) return false;
  const pending = new Map(saved.parts);
  if (pending.size !== saved.parts.length) return false;
  for (const approval of added) {
    if (
      approval?.changeId !== change.id ||
      !Array.isArray(approval.blocks) ||
      !approval.blocks.length
    )
      return false;
    for (const block of approval.blocks) {
      if (typeof block?.range !== 'string' || !pending.delete(key(block.file, block.range)))
        return false;
    }
  }
  return pending.size > 0 && isDeepStrictEqual([...pending], current.parts);
}

export function inspectable(change) {
  return change.status === undefined || change.status === 'proposed' || change.status === 'applied';
}

export function needsRecheck(result, change, table, cache) {
  return (
    !table ||
    !isDeepStrictEqual(result.table.items, table.items) ||
    changeMoved(result, change, cache)
  );
}

// 保存時から変更案の内容か条件が変わったか。承認だけが進んだ場合は変わっていないとみなす。
export function changeMoved(result, change, cache = new Map()) {
  if (!change || !result.changeDigest || !inspectable(change)) return true;
  if (!isDeepStrictEqual(result.specIds, change.specIds)) return true;
  if (!cache.has(change)) {
    const valid = typeof change.patch !== 'string' || digest(change.patch) === change.digest;
    cache.set(change, valid ? inspectionContext(change) : null);
  }
  const current = cache.get(change);
  if (!current) return true;
  if (result.context && result.context.conditions !== current.conditions) return true;
  return change.digest !== result.changeDigest && !onlyApprovals(result, change, current);
}
