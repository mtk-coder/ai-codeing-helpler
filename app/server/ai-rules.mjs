import { claudeKey } from '../integrations/ai-session.mjs';
import { disabledTools, optionalTools, requireTool } from '../services/review/tools.mjs';
import { generationResult, registerOnce } from '../services/tasks/materials.mjs';
import { createRequire } from 'node:module';
import { codex } from '../integrations/codex.mjs';
import { checkChanges } from '../core/ai-rules.mjs';
import { ensure } from '../core/chat-plan.mjs';
import {
  assertStoredInstructionSafe,
  assertChatCandidateCurrent,
  checkedFiles,
  safeStoredInstructionForDisplay,
} from '../core/ai-results.mjs';
import { callClaude, checkPolicyPath } from '../integrations/claude.mjs';
import {
  required,
  find,
  selection,
  resolveRules,
  instruct,
} from '../services/ai-rules/instructions.mjs';
import { chat, finishChat, newTargets, publicComparison } from '../services/ai-rules/chat.mjs';

const require = createRequire(import.meta.url);
const base = '/api/ai-rules';

export function edit(project, data, input, trace) {
  const { action, kind, id } = input;
  if (!['RULE', 'TEMPLATE'].includes(kind)) throw new Error('種類が不正です。');
  const items = kind === 'RULE' ? data.rules : data.templates;
  if (action === 'delete') {
    items.splice(items.indexOf(find(items, id)), 1);
    trace.removeRecord(project, id);
    return { id };
  }
  if (!['create', 'update'].includes(action)) throw new Error('操作が不正です。');
  const title = required(input.title).trim();
  const text = required(input.text);
  const item = action === 'create' ? { id: trace.createId(kind) } : find(items, id);
  if (action === 'update') item.revision = (item.revision ?? 0) + 1;
  Object.assign(item, { title, text });
  if (action === 'create') items.push(item);
  trace.upsertRecord(project, { id: item.id, title, specIds: [] });
  return item;
}

function currentChecks(db, project, resultId) {
  try {
    assertChatCandidateCurrent(db, { projectId: project.id, resultId });
    if (!project.records.some((r) => r.resultId === resultId && r.approvals?.length))
      checkedFiles(project, project.aiResults.find((r) => r.resultId === resultId));
    return { checksPassed: true };
  } catch {
    return {
      checksPassed: false,
      stale: project.aiResults.find((r) => r.resultId === resultId)?.toolReport?.passed === true,
    };
  }
}
const failures = {
  invalid: [
    'format',
    'fields',
    'empty',
    'hidden',
    'evidence',
    'patch',
    'stale',
    'scope',
    'refused',
    'truncated',
  ],
  failed: ['auth', 'billing', 'permission', 'model', 'size', 'rate', 'overloaded', 'request'],
  unknown: ['timeout', 'network', 'server'],
};
function history(project, taskId, visibleIds, db) {
  return (project.aiResults ?? [])
    .filter(
      (r) => r.taskId === taskId && r.projectId === project.id && visibleIds.has(r.instructionId),
    )
    .map(
      ({
        resultId,
        instructionId,
        status,
        analysisId,
        targetVersion,
        targetPaths,
        endpoint,
        model,
        text,
        comparisonId,
        candidateId,
        ...internal
      }) => ({
        resultId,
        instructionId,
        status,
        analysisId,
        targetVersion,
        // 全ファイルの照合では件数だけを返し、履歴ごとに一覧を重複させない。
        targetPaths: internal.targetScope && internal.chatStage === 'compare' ? [] : targetPaths,
        ...(internal.targetScope
          ? { targetScope: internal.targetScope, targetCount: targetPaths.length }
          : {}),
        ...(internal.newPaths ? { newPaths: internal.newPaths } : {}),
        ...(internal.materials
          ? { materials: [...internal.materials.labels, ...internal.materials.paths] }
          : {}),
        endpoint,
        model,
        text: status === 'success' ? text : undefined,
        ...(failures[status]?.includes(internal.failure)
          ? { failure: internal.failure }
          : {}),
        ...(internal.toolReport ? { checks: internal.toolReport.results } : {}),
        ...(comparisonId ? currentChecks(db, project, resultId) : {}),
        ...(status === 'compared' ? publicComparison(internal) : {}),
        ...(status === 'compared' && internal.allowNewFiles
          ? { candidateNewPaths: newTargets({ ...internal, targetPaths }).newPaths }
          : {}),
        ...(comparisonId && candidateId ? { comparisonId, candidateId } : {}),
        changeIds: project.records
          .filter((r) => r.id.startsWith('CHANGE-') && r.resultId === resultId)
          .map((r) => r.id),
      }),
    );
}

// 通信の前に同一依頼をロック下で予約・永続化する。応答は元のプロジェクトだけに保存する。
async function deliver(c, storage, { row, payload, validate }, request) {
  const result = await callClaude(payload, claudeKey(), request, validate);
  return finish(c, storage, { row, result });
}

function finish(c, storage, { row, result }) {
  return storage.updateProjects(c, (db) => {
    const project = db.projects.find((p) => p.id === row.projectId);
    const current = project?.aiResults?.find(
      (r) => r.resultId === row.resultId && r.status === 'pending',
    );
    if (!current) throw new Error('送信記録を確認できません。再送せず履歴を確認してください。');
    if (row.chatStage) return finishChat(db, project, current, result);
    if ((current.toolRevision ?? 0) !== (project.toolSettings?.revision ?? 0))
      result = { status: 'invalid', failure: 'stale' };
    Object.assign(current, result, { finishedAt: new Date().toISOString() });
    return { resultId: current.resultId, status: current.status };
  });
}

export function handle(
  { c, method, url, body, registrationId },
  storage,
  trace,
  request,
  connection,
) {
  const instructions = url.pathname === base + '/instructions';
  if (instructions && (url.searchParams.has('consult') || url.searchParams.has('tracked'))) {
    const { consult } = require('./consult.mjs');
    return consult(
      { c, method, url, body },
      storage ?? require('../storage/projects.mjs'),
      request,
      connection,
    );
  }
  if ((!instructions && url.pathname !== base) || !['GET', 'POST'].includes(method)) return;
  storage ??= require('../storage/projects.mjs');
  const client =
    instructions &&
    body?.ai === 'Codex' &&
    ['preview', 'providerPreview', 'send'].includes(body.action) &&
    c
      ? (connection ?? codex(c))
      : null;
  function run(db) {
    const project = find(db.projects, db.activeProjectId);
    const data = project.aiRules ?? { rules: [], templates: [], instructions: [] };
    const tasks = project.records.filter((record) => record.id.startsWith('TASK-'));
    if (method === 'GET') {
      if (!instructions)
        return {
          projectId: project.id,
          name: project.name,
          disabledTools: disabledTools(project),
          optionalTools,
          tasks: tasks.map((task) => {
            const row = project.tasks?.find((item) => item.id === task.id);
            return {
              ...task,
              ...selection(project, task.id),
              planId: row?.planId,
              canSetRules: Boolean(row),
            };
          }),
          targets: Object.fromEntries(
            tasks.map((t) => [
              t.id,
              (project.impacts?.[t.id]?.direct ?? []).filter((d) => !d.newFile).map((d) => d.file),
            ]),
          ),
          rules: data.rules,
          templates: data.templates,
        };
      const taskId = required(url.searchParams.get('taskId'));
      const stored = data.instructions.filter((item) => item.taskId === taskId);
      const visible = stored.map(safeStoredInstructionForDisplay).filter(Boolean);
      return {
        projectId: project.id,
        results: history(project, taskId, new Set(visible.map((i) => i.id)), db),
        instructions: visible,
        hiddenCount: stored.length - visible.length,
      };
    }
    const key = claudeKey();
    if (key && JSON.stringify(body)?.includes(key)) throw new Error('認証情報は入力できません。');
    if (body?.projectId !== project.id) throw new Error('作業対象を再確認してください。');
    if (!instructions && body.action === 'setTaskRules') {
      find(tasks, body.taskId);
      const task = find(project.tasks ?? [], body.taskId);
      if (Object.hasOwn(body, 'ruleIds')) {
        resolveRules(data, body.ruleIds);
        task.ruleIds = [...body.ruleIds];
      } else delete task.ruleIds;
      return selection(project, task.id);
    }
    trace ??= require('../core/trace.mjs');
    if (instructions) {
      if (url.searchParams.has('chat')) {
        ensure(
          url.search === '?chat' && ['preview', 'providerPreview', 'send'].includes(body.action),
        );
        return chat(db, project, data, find(tasks, body.taskId), body, trace, client);
      }
      ensure(
        !Object.keys(body).some((key) =>
          /^(?:chat|candidate|comparison|evidence|snapshot|selectionRevision|targetScope|allowNew|sourceIds|attached)/i.test(
            key,
          ),
        ),
      );
    }
    if (instructions && body.action === 'check') {
      requireTool(project, 'check_rules');
      const record = find(data.instructions, body.id);
      if (record.taskId !== body.taskId) throw new Error('タスクが一致しません。');
      assertStoredInstructionSafe(record);
      if (Array.isArray(body.changes))
        for (const change of body.changes) checkPolicyPath(required(change?.path));
      return checkChanges(record.policy, body.changes);
    }
    if (!instructions && body.kind === 'RULE' && ['create', 'update'].includes(body.action))
      return registerOnce(project, 'rule', body, registrationId, () => {
        const item = edit(project, data, body, trace);
        project.aiRules = data;
        return generationResult(project, item);
      });
    const result = instructions
      ? instruct(project, data, find(tasks, body.taskId), body, trace, client)
      : edit(project, data, body, trace);
    if (client?.ready && body.action === 'preview') result.codexReady = true;
    project.aiRules = data;
    return result;
  }
  if (
    method === 'GET' ||
    (instructions && ['preview', 'providerPreview', 'check'].includes(body?.action))
  )
    return run(storage.readProjects(c));
  if (client) {
    client.ticket();
    // 隔離の準備前にも確認し、無効な入力では接続を使用しない。
    run(storage.readProjects(c));
    return client
      .send(() => storage.updateProjects(c, run))
      .then((result) => finish(c, storage, result));
  }
  const reserved = storage.updateProjects(c, run);
  if (instructions && body.action === 'send') return deliver(c, storage, reserved, request);
  return reserved;
}
