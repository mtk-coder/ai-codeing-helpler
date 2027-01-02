import { digest, withoutApprovalMarks } from '../../core/patch.mjs';
import { proposalIssue, sourceVersion } from './proposals.mjs';

export function fingerprint(project, change, designId) {
  return savedFingerprint(project, change && withoutApprovalMarks(change), designId);
}

// 以前の版は、承認の操作が書いた欄も照合値に含めて保存していた。
function savedFingerprint(project, change, designId) {
  const design = project.records.find((r) => r.id === designId);
  if (!change || !design || change.status === 'superseded') return null;
  const content = project.documents?.find((doc) => doc.id === designId)?.content;
  return digest(JSON.stringify([change, design, content]));
}

export function conditions(row) {
  const { kind, checklistId, itemId, point, precondition, input, steps, expected, specIds } = row;
  return digest(
    JSON.stringify([
      kind,
      checklistId,
      itemId,
      point,
      precondition,
      input,
      steps,
      expected,
      specIds,
      ...(row.proposal ? [row.proposal] : []),
    ]),
  );
}

// 旧版の置換だけは出典の版を含む候補キーを除き、分類と実際の試験条件で比較する。
// 登録・実行時の照合には引き続き候補全体を含む conditions を使う。
export function replacementKey(row) {
  return JSON.stringify([
    row.changeId,
    row.designId,
    row.title,
    row.proposal?.category,
    conditions({ ...row, proposal: undefined }),
  ]);
}

// 部分承認で残る hunk は旧側の行番号と index 行だけが補正される。
export function fragments(patch) {
  return patch.split(/(?=^diff --git )/m).flatMap((file) => {
    const [header, ...hunks] = file.split(/(?=^@@ -)/m);
    const prefix = header.replace(/^index .*\n/m, '');
    return hunks.length
      ? hunks.map((h) => digest(prefix + h.replace(/^@@ -\d+/, '@@ -')))
      : [digest(file)];
  });
}

// 実装側は承認前の digest と選択ブロックを approvals に移し、最後の差分は残す。
export function approvalContext(project, change, designId) {
  const { status, approvals, patch, blocks, files, base, ...proposal } = change;
  if (
    !['proposed', 'applied'].includes(status) ||
    !Array.isArray(approvals) ||
    !Array.isArray(blocks) ||
    typeof patch !== 'string' ||
    digest(patch) !== change.digest ||
    !change.impact?.base ||
    !base ||
    !files
  )
    return null;
  if (
    approvals.some(
      (a) =>
        a.changeId !== change.id ||
        a.stepId !== change.stepId ||
        a.checklistId !== change.checklistId ||
        !a.blocks?.length ||
        !a.digest,
    )
  )
    return null;
  if (status === 'applied' && approvals.at(-1)?.digest !== change.digest) return null;
  const approved = approvals.flatMap((a) => a.blocks);
  const all = status === 'applied' ? approved : [...approved, ...blocks];
  const annotations = all
    .map((b) => JSON.stringify([b.file, b.range.replace(/^@@ -\d+/, '@@ -'), b.reason, b.itemId]))
    .sort();
  proposal.digest = approvals[0]?.digest ?? change.digest;
  return fingerprint(project, { ...proposal, annotations }, designId);
}

// 以前の照合値は、承認の操作が欄を書き換えると復元できない。今の変更案と一致する間に今の計算へ直す。
export function renewCases(project, change) {
  for (const row of project.testCases ?? []) {
    if (row.changeId !== change.id || !row.sourceHash) continue;
    const sourceHash = fingerprint(project, change, row.designId);
    if (
      row.sourceHash === sourceHash ||
      row.sourceHash !== savedFingerprint(project, change, row.designId)
    )
      continue;
    row.sourceHash = sourceHash;
    if (row.approvalHash) row.approvalHash = approvalContext(project, change, row.designId);
  }
}

export function scope(project, changeId, designId) {
  const change = project.records.find((r) => r.id === changeId);
  const design = project.records.find((r) => r.id === designId);
  if (!change || !design) return null;
  const shared = (change.specIds ?? []).filter((id) => design.specIds?.includes(id));
  if (shared.length) return shared;
  // 直接の関連だけでは、片方だけの仕様まで検証したとはいえない。
  const linked = project.links.some(
    ({ fromId, toId, relation }) =>
      relation?.trim() &&
      ((fromId === changeId && toId === designId) || (fromId === designId && toId === changeId)),
  );
  return linked ? [] : null;
}

export function testTable(project, id) {
  return project.checklists?.find(
    (t) =>
      t.id === id &&
      t.purpose === 'test' &&
      !t.deleted &&
      !t.deletedAt &&
      !project.retiredChecklistIds?.includes(t.id) &&
      (!t.projectId || t.projectId === project.id),
  );
}

export function matchesSources(project, row, shared = scope(project, row.changeId, row.designId)) {
  if (row.proposal && sourceVersion(project, row.specIds) !== row.proposal.specVersion)
    return false;
  if (shared === null || !row.specIds.every((id) => shared.includes(id))) return false;
  const change = project.records.find((r) => r.id === row.changeId);
  if (change.status === 'superseded') return false;
  if (row.conditionsHash && conditions(row) !== row.conditionsHash) return false;
  if (row.point !== undefined || row.conditionsHash) {
    const table = testTable(project, row.checklistId);
    if (table?.items.find((i) => i.id === row.itemId)?.text.trim() !== row.point) return false;
  }
  if (
    [fingerprint, savedFingerprint].some(
      (hash) => hash(project, change, row.designId) === row.sourceHash,
    )
  )
    return true;
  if (!change.approvals?.length) return false;
  if (!row.approvalHash) {
    // 旧形式は最終承認直前のレコードを完全に照合できる場合だけ引き継ぐ。
    return (
      !row.conditionsHash &&
      change.status === 'applied' &&
      change.approvals.at(-1).digest === change.digest &&
      fingerprint(
        project,
        { ...change, status: 'proposed', approvals: change.approvals.slice(0, -1) },
        row.designId,
      ) === row.sourceHash
    );
  }
  if (
    change.approvals.length <= row.approvalCount ||
    change.approvals[row.approvalCount].digest !== row.patchDigest ||
    approvalContext(project, change, row.designId) !== row.approvalHash
  )
    return false;
  const original = new Set(row.fragments);
  return fragments(change.patch).every((part) => original.has(part));
}

// 要件対応表も、旧候補の合格を現在の実行結果から除外する。
export function reviewCase(project, row, shared = scope(project, row.changeId, row.designId)) {
  const valid = matchesSources(project, row, shared);
  const reason = valid && proposalIssue(project, row);
  const needsReview = !valid || Boolean(reason && (!row.proposal.incomplete || row.runs?.length));
  return {
    ...row,
    ...(reason ? { proposal: { ...row.proposal, incomplete: true, reason } } : {}),
    needsReview,
    status: needsReview ? 'pending' : row.status,
  };
}

export function current(project, row, shared) {
  return !reviewCase(project, row, shared).needsReview;
}

// 選択差分は候補全体の digest とは異なる。実行時の両方と対象版・設定を結び付ける。
export function selectionConditions(project, change, receipt) {
  return digest(
    JSON.stringify([
      project.id,
      project.toolSettings,
      change.id,
      change.taskId,
      change.resultId,
      change.status,
      change.digest,
      change.targetVersion,
      change.targetPaths,
      change.expectedTargets,
      change.approvals,
      receipt.patchDigest,
      receipt.targets,
      receipt.basis,
      receipt.status,
    ]),
  );
}
