import { suggestNextTask } from '../review/next-task.mjs';
import { claudeKey, claudeTicket } from '../../integrations/ai-session.mjs';
import { gateTool } from '../tasks/phase-gate.mjs';
import { traceSummary } from '../review/traceability.mjs';
import { analyze, summary } from '../review/spec-change.mjs';
import {
  specTool,
  specSources,
  traceSources,
  catalog,
  report,
  requiredTools,
  requireAvailable,
  requireTool,
  verifyReport,
} from '../review/tools.mjs';
import { inspectReply } from '../../core/chat-response.mjs';
import {
  collect,
  sources,
  comparisonPrompt,
  generationPrompt,
  comparison,
  generated,
  ensure,
  fingerprint,
  chosen,
  validateSnapshot,
} from '../../core/chat-plan.mjs';
import {
  candidateSeal,
  checkedFiles,
  assertAiInstructionCurrent,
  snapshotTargets,
  instructionVersion,
  manualPolicyText,
} from '../../core/ai-results.mjs';
import { codexMessage, endpoint as codexEndpoint } from '../../integrations/codex.mjs';
import { endpoint as claudeEndpoint, message, checkPublic } from '../../integrations/claude.mjs';
import {
  filePart,
  find,
  instruct,
  instructionLimit,
  proof,
  requireAcknowledged,
  reviewInstruction,
  saveInstruction,
} from './instructions.mjs';

// 過去の判断は表示専用。登録簿の内部スナップショットや切替世代は公開しない。
export function publicComparison({ comparison: decision, binding, snapshot, comparisonHash }) {
  try {
    ensure(comparisonHash === fingerprint([binding, snapshot, decision]));
    sources(snapshot);
    return { decision, references: sourceIndex(snapshot) };
  } catch {
    return {};
  }
}

function sourceIndex(snapshot) {
  return snapshot.evidence.map(({ id, sourceId, location, kind, checklistId, itemId }, index) => ({
    ref: 'E' + (index + 1),
    id,
    sourceId,
    location,
    kind,
    checklistId,
    itemId,
  }));
}
function latest(project, taskId) {
  return project.aiResults?.findLast((r) => r.taskId === taskId && r.chatStage === 'compare');
}

function checkReview(project, review, binding) {
  ensure(review === latest(project, review.taskId) && review.binding === binding);
  const record = find(project.aiRules.instructions, review.instructionId);
  ensure(
    record.taskId === review.taskId &&
      instructionVersion(project, record) === review.instructionVersion,
  );
}
export function chat(db, project, data, task, input, trace, client) {
  const { chatStage, ai, ruleIds, templateId, policy, comparisonId, candidateId } = input;
  const compare = chatStage === 'compare';
  ensure(Array.isArray(ruleIds) && input.projectId === db.activeProjectId);
  ensure(
    compare
      ? comparisonId === undefined && candidateId === undefined
      : chatStage === 'generate' && comparisonId && candidateId,
  );
  ensure(ai !== 'Codex' || client);
  requireAvailable(project, task);
  if (input.historyId !== undefined) {
    requireTool(project, 'get_history');
    const previous = project.aiResults?.find((r) => r.resultId === input.historyId);
    ensure(
      previous?.projectId === project.id &&
        previous.taskId === task.id &&
        previous.chatStage === 'generate' &&
        previous.status === 'success' &&
        previous.toolRevision === (project.toolSettings?.revision ?? 0),
    );
  }
  const draft = instruct(project, data, task, { ...input, action: 'preview' }, trace, client);
  const snapshot = collect(db, input);
  requiredTools(project, snapshot);
  const full = snapshotTargets(project, task.id, policy, input.targetPaths);
  const version = instructionVersion(project, { taskId: task.id, ruleIds, templateId });
  const binding = fingerprint([
    draft.instruction,
    ai,
    version,
    full.targetVersion,
    snapshot.version,
  ]);
  let candidate, review;
  if (!compare) {
    ({ row: review, candidate } = chosen(project, comparisonId, candidateId));
    checkReview(project, review, binding);
    verifyReport(project, review, review);
    ensure(review.taskId === task.id && !review.selectedResultId);
    validateSnapshot(db, review.snapshot);
  }
  const previewId = proof(
    'chat',
    'preview',
    chatStage,
    draft.previewId,
    binding,
    comparisonId,
    candidateId,
    latest(project, task.id)?.resultId,
  );
  if (input.action === 'preview') return { ...draft, previewId };
  ensure(input.previewId === previewId);
  const paths = compare
    ? full.targetPaths
    : [...new Set(candidate.targets.map((t) => t.path))].sort();
  const { files, ...target } = compare ? full : snapshotTargets(project, task.id, policy, paths);
  const actual =
    draft.instruction.slice(0, -manualPolicyText(policy).length) +
    '許可（指定ファイル以外は禁止） ' +
    JSON.stringify(paths) +
    '\n\n上限 ' +
    paths.length +
    ' ファイル、追加と削除の合計 ' +
    policy.maxLines +
    ' 行';
  const body = message(actual, files);
  body.system = compare ? comparisonPrompt : generationPrompt;
  if (compare && project.toolSettings?.runner)
    body.system +=
      ' 複数関数・クラス・型定義や関数本文に限定できない変更は対象を「ファイル全体」と明示し、利用者の案選択を待つこと。';
  body.messages[0].content += '\n\n根拠抜粋\n' + JSON.stringify(sources(snapshot));
  if (candidate)
    body.messages[0].content += '\n\n選択案\n' + JSON.stringify({ candidateId, ...candidate });
  const endpoint = client ? codexEndpoint : claudeEndpoint;
  const payload = client ? codexMessage(body) : body;
  ensure(Buffer.byteLength(JSON.stringify(payload)) <= 128 * 1024);
  const deliveryId = fingerprint([binding, endpoint, payload]);
  const confirmation = proof('chat', 'send', chatStage, previewId, [
    deliveryId,
    comparisonId,
    candidateId,
    latest(project, task.id)?.resultId,
    client ? client.ticket() : claudeTicket(),
  ]);
  const previous = project.aiResults?.find(
    (r) => r.deliveryId === deliveryId && r.status !== 'failed',
  );
  if (previous) {
    if (
      compare &&
      input.action === 'providerPreview' &&
      previous === latest(project, task.id) &&
      previous.status === 'compared' &&
      !previous.selectedResultId
    ) {
      ensure(previous.comparisonHash === fingerprint([binding, snapshot, previous.comparison]));
      return {
        reused: true,
        comparisonId: previous.resultId,
        comparison: previous.comparison,
        references: sourceIndex(snapshot),
      };
    }
    throw new Error('同じ依頼は送信手続き済みです。履歴を確認してください。');
  }
  const evidence = snapshot.evidence.map((e, i) => ['根拠 E' + (i + 1), e.excerpt]);
  const caution = reviewInstruction(data, task, input, ruleIds, [
    ...files.map(filePart),
    ...evidence,
    ...(candidate ? [['選択案', JSON.stringify(candidate, null, 1)]] : []),
  ]);
  if (input.action === 'providerPreview') {
    ensure(
      Buffer.byteLength(
        JSON.stringify({ ...input, action: 'send', confirmation, approved: true }),
      ) <= instructionLimit,
    );
    return {
      endpoint,
      payload: caution.hidden(payload),
      confirmation,
      ...target,
      references: sourceIndex(snapshot),
      ...(caution.rows.length ? { cautions: caution.rows } : {}),
    };
  }
  ensure(input.action === 'send' && input.approved === true && input.confirmation === confirmation);
  requireAcknowledged(caution.rows, input);
  if (!client && !claudeKey()?.trim())
    throw new Error('Claude 接続設定を確認してください。');
  const record = saveInstruction(
    project,
    data,
    task,
    input,
    trace,
    { ...policy, allowedPaths: paths, maxFiles: paths.length },
    actual,
  );
  const row = {
    resultId: compare ? trace.createId('COMPARISON') : 'RESULT-' + trace.createId('CHAT'),
    projectId: project.id,
    taskId: task.id,
    instructionId: record.id,
    ai,
    ...target,
    endpoint,
    model: payload.model,
    deliveryId,
    confirmation,
    instructionVersion: instructionVersion(project, record),
    toolRevision: project.toolSettings?.revision ?? 0,
    status: 'pending',
    createdAt: record.createdAt,
    chatStage,
    binding,
    ...(compare ? { snapshot } : { comparisonId, candidateId, evidenceRequired: true }),
  };
  if (review) {
    review.selectedResultId = row.resultId;
    review.candidateId = candidateId;
  }
  (project.aiResults ??= []).push(row);
  // 生応答は finishChat で最新の登録簿と照合した後にだけ保存する。
  return {
    row,
    payload,
    validate: (raw) => {
      ensure(typeof raw === 'string' && Buffer.byteLength(raw) <= 128 * 1024);
      return raw;
    },
  };
}

export function finishChat(db, project, row, result) {
  row.finishedAt = new Date().toISOString();
  row.status = ['unknown', 'failed'].includes(result.status) ? result.status : 'invalid';
  const compare = row.chatStage === 'compare';
  if (result.status !== 'success' && result.failure) row.failure = result.failure;
  // 接続先が受け付けなかった生成は、同じ照合結果からもう一度確認できる。
  if (row.status === 'failed' && !compare) {
    const review = project.aiResults.find((r) => r.resultId === row.comparisonId);
    if (review?.selectedResultId === row.resultId) {
      delete review.selectedResultId;
      delete review.candidateId;
    }
  }
  let verifiedScope = false;
  if (result.status === 'success') {
    try {
      const review = compare ? row : chosen(project, row.comparisonId, row.candidateId).row;
      checkReview(project, review, row.binding);
      requiredTools(project, review.snapshot);
      validateSnapshot(db, review.snapshot);
      const record = find(project.aiRules.instructions, row.instructionId);
      ensure(instructionVersion(project, record) === row.instructionVersion);
      const current = snapshotTargets(project, row.taskId, record.policy, row.targetPaths);
      ensure(current.targetVersion === row.targetVersion);
      if (!compare) verifyReport(project, review, review);
      if (!compare)
        ensure(review.selectedResultId === row.resultId && review.candidateId === row.candidateId);
      verifiedScope = true;
      if (compare) {
        row.comparison = comparison(result.text, row.snapshot, row.targetPaths);
        row.comparisonHash = fingerprint([row.binding, row.snapshot, row.comparison]);
        row.toolReport = report(project, row, row, current.files);
        row.status = 'compared';
        return {
          status: row.status,
          comparisonId: row.resultId,
          comparison: row.comparison,
          references: sourceIndex(row.snapshot),
        };
      }
      const { candidate } = chosen(project, row.comparisonId, row.candidateId);
      const answer = generated(result.text, review.snapshot, candidate, row.candidateId);
      row.chatBlocks = answer.blocks;
      row.text = answer.text;
      row.toolReport = report(project, review, row, current.files);
      row.seal = candidateSeal(row, review);
      row.status = 'success';
    } catch {
      row.status = 'invalid';
      const detail = verifiedScope
        ? inspectReply(result.text, row.chatStage)
        : { failure: 'stale' };
      row.failure = detail.failure;
      return { status: row.status, resultId: row.resultId, ...detail };
    }
  }
  return {
    status: row.status,
    resultId: row.resultId,
    ...(row.toolReport ? { checksPassed: row.toolReport.passed } : {}),
    ...(row.failure ? { failure: row.failure } : {}),
  };
}

// 外部クライアントには確認済みのスナップショットから、指定した検査の結果だけを渡す。
export function callTool(db, name, args, scope) {
  ensure(catalog.some((t) => t.name === name) && Object.keys(args).length === 3);
  const { projectId, taskId, resultId } = args;
  ensure([projectId, taskId, resultId].every((s) => typeof s === 'string' && s.length > 0));
  if (scope)
    ensure(
      scope.projectId === projectId &&
        scope.taskId === taskId &&
        scope.resultId === resultId &&
        scope.selectionRevision === db.selectionRevision,
    );
  const project = db.projects.find((p) => p.id === projectId && p.id === db.activeProjectId);
  ensure(project);
  requireTool(project, name);
  if (name === specTool) for (const source of specSources) requireTool(project, source);
  const row = project.aiResults?.find((r) => r.resultId === resultId);
  ensure(
    row?.projectId === projectId &&
      row.taskId === taskId &&
      ['compared', 'success'].includes(row.status),
  );
  const review =
    row.chatStage === 'compare' ? row : chosen(project, row.comparisonId, row.candidateId).row;
  ensure(
    review.projectId === projectId &&
      review.taskId === taskId &&
      review.snapshot.taskId === taskId &&
      review.snapshot.projectId === projectId,
  );
  checkReview(project, review, row.binding);
  validateSnapshot(db, review.snapshot);
  ensure(publicComparison(review).decision);
  if (row !== review) {
    verifyReport(project, review, review);
    assertAiInstructionCurrent(project, resultId);
    ensure(row.seal === candidateSeal(row, review) && review.selectedResultId === resultId);
  }
  verifyReport(project, review, row, false);
  const files = checkedFiles(project, row);
  if (name === 'suggest_next_task') {
    requireTool(project, 'get_task');
    const next = suggestNextTask(project);
    // MCP の登録範囲外にある他タスクの情報は返さない。
    // TASK-UUID 内の SK- を鍵と誤判定しない。引数と同一の ID のみ返す。
    if (
      next?.taskId === taskId &&
      !/^TASK-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(taskId)
    )
      checkPublic(taskId);
    return next?.taskId === taskId
      ? { name, status: 'passed', details: [taskId, next.reason] }
      : { name, status: 'skipped', details: ['対象タスクは候補外です。'] };
  }
  if (name === specTool) {
    const task = project.tasks.find((t) => t.id === taskId);
    const details = (task.specIds ?? []).flatMap((id) => {
      const result = analyze(project, id);
      return result ? [id, ...summary(result)] : [];
    });
    for (const line of details) checkPublic(line);
    return details.length
      ? { name, status: 'passed', details }
      : { name, status: 'skipped', details: ['比較できる旧版なし'] };
  }
  if (name === 'check_phase_gate') {
    const output = gateTool(project);
    for (const line of output.details) checkPublic(line);
    return output;
  }
  if (name === 'check_traceability') {
    for (const key of traceSources) requireTool(project, key);
    return traceSummary(project, taskId);
  }
  // MCP と HTTP の読取で Docker の起動権限を与えない。
  const result =
    name === 'run_tests' && project.toolSettings?.runner
      ? row.toolReport.results.find((r) => r.name === name)
      : report(project, review, row, files, name).results.find((r) => r.name === name);
  if (name === 'run_tests' && result?.status === 'skipped') return result;
  ensure(
    fingerprint([result]) === fingerprint([row.toolReport.results.find((r) => r.name === name)]),
  );
  const output = result ?? {
    name,
    status: 'skipped',
    details: [
      name === 'run_tests'
        ? '未実施　生成前または許可された動作試験がありません。'
        : '未実施または対象なし',
    ],
  };
  for (const line of output.details) checkPublic(line);
  return { name, status: output.status, details: output.details };
}
