import { isDeepStrictEqual } from 'node:util';
import { digest } from '../../core/patch.mjs';
import { describe, partition } from './blocks.mjs';
import { parseResponse } from './ai-result.mjs';

const text = (value) => typeof value === 'string' && value.trim().length > 0;
function requireMatch(ok) {
  if (!ok)
    throw new Error('候補・実差分・根拠の対応を確認できません。資料と候補を再確認してください。');
}

function checkFlow(flow) {
  requireMatch(Array.isArray(flow?.nodes) && flow.nodes.length && Array.isArray(flow.edges));
  const ids = new Set();
  for (const { id, label, changed } of flow.nodes) {
    requireMatch(text(id) && text(label) && typeof changed === 'boolean' && !ids.has(id));
    ids.add(id);
  }
  const outgoing = new Map();
  for (const { from, to, label } of flow.edges) {
    requireMatch(ids.has(from) && ids.has(to) && typeof label === 'string');
    const labels = outgoing.get(from) ?? [];
    labels.push(label);
    outgoing.set(from, labels);
  }
  for (const labels of outgoing.values()) {
    if (labels.length > 1)
      requireMatch(labels.every(text) && new Set(labels).size === labels.length);
  }
}

function bind(candidate, parsed, checklistId, itemId) {
  const { blocks, snapshot } = candidate;
  const original = describe(
    parsed.patch,
    parsed.blocks.map((b) => b.reason),
  );
  requireMatch(Array.isArray(blocks) && blocks.length === original.length);
  const evidence = new Map(snapshot.evidence.map((row) => [row.id, row]));
  requireMatch(evidence.size === snapshot.evidence.length);
  const assigned = new Set();
  for (const block of blocks) {
    const {
      path,
      hunkIndex,
      evidenceIds,
      functionName,
      reason,
      impact,
      tests,
      beforeFlow,
      afterFlow,
    } = block;
    const actual = original[hunkIndex];
    requireMatch(
      Number.isSafeInteger(hunkIndex) &&
        actual &&
        !assigned.has(hunkIndex) &&
        text(path) &&
        actual.file === 'diff --git a/' + path + ' b/' + path &&
        actual.reason === reason &&
        text(functionName) &&
        text(impact) &&
        Array.isArray(tests) &&
        tests.length &&
        tests.every(text),
    );
    assigned.add(hunkIndex);
    checkFlow(beforeFlow);
    checkFlow(afterFlow);
    requireMatch(Array.isArray(evidenceIds) && new Set(evidenceIds).size === evidenceIds.length);
    const references = evidenceIds.map((id) => {
      const row = evidence.get(id);
      requireMatch(
        /^[0-9a-f]{64}$/.test(id) &&
          row &&
          text(row.sourceId) &&
          text(row.version) &&
          text(row.location) &&
          text(row.excerpt),
      );
      const { kind, sourceId, checklistId, itemId, location, excerpt } = row;
      return {
        kind,
        sourceId,
        location,
        excerpt,
        ...(kind === 'viewpoint' ? { checklistId, itemId } : {}),
      };
    });
    for (const kind of ['spec', 'viewpoint', 'rule'])
      requireMatch(references.some((row) => row.kind === kind));
    requireMatch(
      references.every((row) => row.kind !== 'rule' || snapshot.ruleIds.includes(row.sourceId)),
    );
    requireMatch(
      text(checklistId) &&
        text(itemId) &&
        references.some(
          (row) =>
            row.kind === 'viewpoint' &&
            row.sourceId === checklistId &&
            row.checklistId === checklistId &&
            row.itemId === itemId,
        ),
    );
    actual.itemId = itemId;
    const publicFlow = (flow) => ({
      nodes: flow.nodes.map(({ id, label, changed }) => ({ id, label, changed })),
      edges: flow.edges.map(({ from, to, label }) => ({ from, to, label })),
    });
    actual.chat = {
      hunkIndex,
      functionName,
      impact,
      tests,
      beforeFlow: publicFlow(beforeFlow),
      afterFlow: publicFlow(afterFlow),
      references,
    };
  }
  return original;
}

// 先行ブロックの挿入・削除で残りの行番号も ID も変わる。保存結果から承認順に再構築する。
function replay(change, patch, blocks) {
  for (const approval of change.approvals) {
    const ids = approval.blocks.map((b) => b.id);
    requireMatch(
      approval.changeId === change.id &&
        approval.digest === digest(patch) &&
        isDeepStrictEqual(
          approval.blocks,
          blocks.filter((b) => ids.includes(b.id)),
        ),
    );
    const { pending, reasons } = partition(patch, blocks, ids);
    const rest = blocks.filter((b) => !ids.includes(b.id));
    requireMatch(
      pending &&
        (!change.chatCandidate ||
          isDeepStrictEqual(
            approval.pendingBlockIds,
            rest.map((b) => b.id),
          )),
    );
    blocks = describe(pending, reasons).map((b, i) => ({ ...rest[i], ...b }));
    patch = pending;
  }
  requireMatch(
    change.patch === patch &&
      change.digest === digest(patch) &&
      isDeepStrictEqual(change.blocks, blocks),
  );
}

// 旧形式には生成時の根拠がないため、取込時の関連仕様と選択先を固定する。
// 取込時の記録がない提案を現在の資料で遡及承認しない。
function verifyLegacy(db, project, change, result, importing) {
  const task = project.tasks.find((row) => row.id === change.taskId);
  const specs = (task.specIds ?? []).map((id) => {
    const rows = (project.documents ?? []).filter((row) => row.id === id);
    return [id, rows];
  });
  const version = digest(
    JSON.stringify([
      project.id,
      db.selectionRevision,
      specs,
      change.checklistId,
      change.blocks[0].itemId,
      change.responseDigest,
    ]),
  );
  if (importing) change.sourceVersion = version;
  requireMatch(change.sourceVersion === version && change.responseDigest === digest(result.text));
  const parsed = parseResponse(result.text);
  const blocks = describe(
    parsed.patch,
    parsed.blocks.map((b) => b.reason),
  ).map((b) => ({ ...b, itemId: change.blocks[0].itemId }));
  replay(change, parsed.patch, blocks);
}

// マーカーは要求本文から受け取らない。
export function checkChatEvidence(db, project, change, tools, importing = false) {
  try {
    verify(db, project, change, tools, importing);
  } catch {
    throw new Error(
      '候補と根拠を照合できません。案件、資料、観点を再確認し候補を作り直してください。',
    );
  }
}

function verify(db, project, change, tools, importing) {
  const { resultId } = change;
  const rows = (project.aiResults ?? []).filter((row) => row.resultId === resultId);
  requireMatch(text(resultId) && rows.length <= 1);
  const [saved] = rows;
  const result = tools.getAiResult(project, resultId);
  // 一部の識別情報が失われても、新しいチャット結果を通常の旧結果として扱わない。
  const chatFields = [
    'chatStage',
    'evidenceRequired',
    'comparisonId',
    'candidateId',
    'chatBlocks',
    'binding',
    'seal',
    'snapshot',
  ];
  const chat =
    resultId.startsWith('RESULT-CHAT-') ||
    chatFields.some((key) => Object.hasOwn(saved ?? {}, key) || Object.hasOwn(result ?? {}, key)) ||
    project.aiResults?.some((row) => row.selectedResultId === resultId);
  if (!chat && !change.chatCandidate && !change.blocks.some((b) => b.chat))
    return verifyLegacy(db, project, change, result, importing);
  requireMatch(
    typeof tools.assertChatCandidateCurrent === 'function' &&
      typeof tools.validateChatEvidence === 'function',
  );
  requireMatch(
    resultId.startsWith('RESULT-CHAT-') &&
      saved?.chatStage === 'generate' &&
      saved.evidenceRequired === true &&
      result?.evidenceRequired === true &&
      result.resultId === resultId &&
      result.projectId === project.id &&
      result.taskId === change.taskId &&
      result.instructionId === change.instructionId &&
      result.analysisId === change.impact.id &&
      change.responseDigest === digest(result.text),
  );
  const candidate = tools.assertChatCandidateCurrent(db, { projectId: project.id, resultId });
  const { comparisonId, candidateId, snapshot, blocks } = candidate;
  requireMatch(
    db.activeProjectId === project.id &&
      Number.isSafeInteger(db.selectionRevision) &&
      db.selectionRevision >= 0 &&
      db.selectionRevision === snapshot.selectionRevision &&
      text(comparisonId) &&
      text(candidateId) &&
      saved.comparisonId === comparisonId &&
      saved.candidateId === candidateId &&
      snapshot.projectId === project.id &&
      text(snapshot.version) &&
      Array.isArray(snapshot.ruleIds) &&
      snapshot.ruleIds.length &&
      snapshot.ruleIds.every(text) &&
      new Set(snapshot.ruleIds).size === snapshot.ruleIds.length &&
      isDeepStrictEqual(new Set(snapshot.ruleIds), new Set(change.instruction.ruleIds)) &&
      snapshot.taskId === change.taskId &&
      Array.isArray(snapshot.issues) &&
      !snapshot.issues.length,
  );
  const parsed = parseResponse(result.text);
  const items = project.checklists
    .find((row) => row.id === change.checklistId)
    ?.items.filter((item) => item.id === change.blocks[0].itemId);
  requireMatch(items?.length === 1 && !items[0].deleted && !items[0].deletedAt);
  const original = bind(candidate, parsed, change.checklistId, change.blocks[0].itemId);
  const evidenceIds = [...new Set(blocks.flatMap((b) => b.evidenceIds))];
  const validation = tools.validateChatEvidence(db, { snapshot, evidenceIds });
  requireMatch(
    validation.ok === true && Array.isArray(validation.issues) && !validation.issues.length,
  );
  const identity = { comparisonId, candidateId, version: digest(JSON.stringify(candidate)) };
  if (importing) {
    requireMatch(
      !change.approvals.length &&
        isDeepStrictEqual(
          change.blocks,
          original.map(({ id, file, range, reason, itemId }) => ({
            id,
            file,
            range,
            reason,
            itemId,
          })),
        ),
    );
    change.blocks = original;
    change.chatCandidate = identity;
  }
  requireMatch(isDeepStrictEqual(change.chatCandidate, identity));
  replay(change, parsed.patch, original);
}
