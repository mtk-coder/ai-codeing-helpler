import { createRequire } from 'node:module';
import { codex, codexMessage, endpoint as codexEndpoint } from '../integrations/codex.mjs';
import { validatePolicy, checkChanges } from '../core/ai-rules.mjs';
import { digest } from '../core/patch.mjs';
import {
  snapshotTargets,
  instructionVersion,
  assertStoredInstructionSafe,
  taskUuid,
  manualPolicyText,
  safeStoredInstructionForDisplay,
} from '../core/ai-results.mjs';
import {
  callClaude,
  checkPolicyPath,
  checkPublic,
  endpoint as claudeEndpoint,
  message,
} from '../integrations/claude.mjs';

const require = createRequire(import.meta.url);
const base = '/api/ai-rules';
const instructionLimit = 1024 * 1024;

function required(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('必須項目を入力してください。');
  return value;
}

function find(items, id) {
  const item = items.find((entry) => entry.id === id);
  if (!item) throw new Error('指定した項目がありません。');
  return item;
}

function edit(project, data, input, trace) {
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

// TASK-UUID の SK- は鍵の接頭辞にも一致する。タスクAPIの登録と計画への
// 紐付けを確認できた ID 欄だけを検査から外し、自由入力には置換を行わない。
function issuedTask(project, task) {
  const { planId } = task;
  if (typeof planId !== 'string' || !planId.startsWith('PLAN-')) return false;
  const plans = project.plans?.filter((p) => p.id === planId);
  const records = project.records.filter((r) => r.id === planId);
  const tasks = project.tasks?.filter((t) => t.id === task.id);
  const links = project.links.filter((l) => l.toId === task.id && l.relation === 'hasTask');
  return (
    taskUuid.test(task.id) &&
    tasks?.length === 1 &&
    tasks[0].planId === planId &&
    plans?.length === 1 &&
    records.length === 1 &&
    (plans[0].title === undefined || plans[0].title === records[0].title) &&
    JSON.stringify(plans[0].specIds ?? []) === JSON.stringify(records[0].specIds ?? []) &&
    links.length === 1 &&
    links[0].fromId === planId
  );
}

function selection(project, taskId, input = {}) {
  const task = project.tasks?.find((row) => row.id === taskId);
  for (const [ruleSource, owner] of [
    ['manual', input],
    ['task', task],
    ['project', project.defaults],
  ]) {
    if (owner && Object.hasOwn(owner, 'ruleIds')) return { ruleSource, ruleIds: owner.ruleIds };
  }
  return { ruleSource: 'none', ruleIds: [] };
}

function resolveRules(data, ruleIds) {
  if (!Array.isArray(ruleIds) || new Set(ruleIds).size !== ruleIds.length)
    throw new Error('適用する規約を重複なく選択してください。');
  return ruleIds.map((id) => find(data.rules, id));
}

function instruct(project, data, task, input, trace, client) {
  const { ai, templateId, action } = input;
  if (!['Codex', 'Claude'].includes(ai)) throw new Error('AIを選択してください。');
  const { ruleIds, ruleSource } = selection(project, task.id, input);
  const rules = resolveRules(data, ruleIds);
  if (!rules.length) throw new Error('適用する規約を選択してください。');
  const resolved = { ...input, ruleIds };
  const template = find(data.templates, templateId);
  const { allowedPaths, deniedPaths, maxFiles, maxLines } = input.policy ?? {};
  const policy = { allowedPaths, deniedPaths, maxFiles, maxLines };
  validatePolicy(policy);
  for (const path of [...allowedPaths, ...deniedPaths]) checkPolicyPath(path);
  const prefixFor = (id) => [
    template.text,
    'タスク ' + id + ' ' + task.title,
    required(input.request),
    ...rules.map((rule) => '規約 ' + rule.title + '\n' + rule.text),
  ];
  const prefix = prefixFor(task.id);
  checkPublic((issuedTask(project, task) ? prefixFor('') : prefix).join('\n\n'));
  const instruction = [...prefix, manualPolicyText(policy)].join('\n\n');
  // 本文を二重送信せず、確認した内容と選択先を再生成時に照合する。
  const previewId = digest(
    JSON.stringify([
      project.id,
      task.id,
      task.specIds,
      ai,
      ruleSource,
      rules.map(({ id, revision }) => [id, revision]),
      templateId,
      template.revision,
      template.title,
      policy,
      instruction,
    ]),
  );
  if (action === 'providerPreview' || action === 'send') {
    if (ai === 'Codex' && !client) throw new Error('AI接続設定をご確認ください。');
    if (input.previewId !== previewId) throw new Error(ai + ' の指示を再確認してください。');
    const endpoint = client ? codexEndpoint : claudeEndpoint;
    // 範囲違反のメッセージに未検査のパスを含めない。
    if (Array.isArray(input.targetPaths))
      for (const path of input.targetPaths) checkPolicyPath(required(path));
    const { files, ...target } = snapshotTargets(project, task.id, policy, input.targetPaths);
    const actual = [
      ...prefix,
      '許可（指定ファイル以外は禁止） ' + JSON.stringify(target.targetPaths),
      '上限 ' + maxFiles + ' ファイル、追加と削除の合計 ' + maxLines + ' 行',
    ].join('\n\n');
    // 選択パスとファイル本文は snapshotTargets 内で個別に検査済み。
    const body = message(actual, files);
    const payload = client ? codexMessage(body) : body;
    if (client && Buffer.byteLength(JSON.stringify(payload)) > 128 * 1024)
      throw new Error('送信内容を128 KiB以内にしてください。');
    const version = instructionVersion(project, { taskId: task.id, ruleIds, templateId });
    const confirmation = digest(
      JSON.stringify([
        previewId,
        version,
        target,
        endpoint,
        payload,
        ...(client ? [client.ticket()] : []),
      ]),
    );
    // 確認は規約全体に結び付ける。予約は未選択パスなど送信されない入力に依存させない。
    const deliveryId = digest(
      JSON.stringify([project.id, task.id, target.targetVersion, endpoint, payload]),
    );
    if (
      project.aiResults?.some((r) => {
        if (r.deliveryId) return r.deliveryId === deliveryId;
        // 旧予約には送信IDがないため、保存した実指示と同じファイル版で照合する。
        return (
          r.confirmation === confirmation ||
          (r.projectId === project.id &&
            r.taskId === task.id &&
            r.targetVersion === target.targetVersion &&
            r.endpoint === endpoint &&
            r.model === payload.model &&
            data.instructions.find((i) => i.id === r.instructionId)?.instruction === actual)
        );
      })
    )
      throw new Error('同じ依頼は送信手続き済みです。履歴を確認してください。');
    if (action === 'providerPreview') {
      if (
        Buffer.byteLength(
          JSON.stringify({ ...input, action: 'send', confirmation, approved: true }),
        ) > instructionLimit
      )
        throw new Error('送信操作の JSON は 1 MiB までです。依頼やパスを短くしてください。');
      return { endpoint, payload, confirmation, ...target };
    }
    if (input.approved !== true || input.confirmation !== confirmation)
      throw new Error('送信内容を再確認してください。');
    if (!client && !process.env.ANTHROPIC_API_KEY?.trim())
      throw new Error('サーバーの Claude API キーが未設定です。');
    const record = saveInstruction(project, data, task, resolved, trace, policy, actual);
    const row = {
      resultId: trace.createId('RESULT'),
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
      status: 'pending',
      createdAt: record.createdAt,
    };
    (project.aiResults ??= []).push(row);
    return { row, payload };
  }
  if (action === 'preview') {
    const recordBody = { ...input, action: 'record', previewId };
    // 依頼用 JSON の上限。AI に渡す前に記録リクエストのサイズを検査する。
    if (Buffer.byteLength(JSON.stringify(recordBody)) > instructionLimit)
      throw new Error('記録できる長さを超えています。依頼やパスを短くしてください。');
    return { instruction, previewId, ruleIds, ruleSource };
  }
  if (action !== 'record' || input.previewId !== previewId || 'instruction' in input)
    throw new Error('指示を再確認してください。');
  return saveInstruction(project, data, task, resolved, trace, policy, instruction);
}

function saveInstruction(
  project,
  data,
  task,
  { ai, ruleIds, templateId },
  trace,
  policy,
  instruction,
) {
  const id = trace.createId('INSTRUCTION');
  const record = {
    id,
    taskId: task.id,
    specIds: [...task.specIds],
    ai,
    ruleIds,
    templateId,
    policy,
    instruction,
    createdAt: new Date().toISOString(),
  };
  assertStoredInstructionSafe(record);
  trace.upsertRecord(project, { id, title: ai + ' ' + task.title, specIds: record.specIds });
  for (const toId of [task.id, templateId, ...ruleIds]) {
    trace.linkRecords(project, {
      fromId: id,
      toId,
      relation: toId === task.id ? 'instructs' : 'uses',
    });
  }
  data.instructions.push(record);
  return record;
}

function history(project, taskId, visibleIds) {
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
      }) => ({
        resultId,
        instructionId,
        status,
        analysisId,
        targetVersion,
        targetPaths,
        endpoint,
        model,
        text,
        changeIds: project.records
          .filter((r) => r.id.startsWith('CHANGE-') && r.resultId === resultId)
          .map((r) => r.id),
      }),
    );
}

// 通信の前に同一依頼をロック下で予約・永続化する。応答は元のプロジェクトだけに保存する。
async function deliver(c, storage, { row, payload }, request) {
  const result = await callClaude(payload, process.env.ANTHROPIC_API_KEY, request);
  return finish(c, storage, { row, result });
}

function finish(c, storage, { row, result }) {
  return storage.updateProjects(c, (db) => {
    const project = db.projects.find((p) => p.id === row.projectId);
    const current = project?.aiResults?.find(
      (r) => r.resultId === row.resultId && r.status === 'pending',
    );
    if (!current) throw new Error('送信記録を確認できません。再送せず履歴を確認してください。');
    Object.assign(current, result, { finishedAt: new Date().toISOString() });
    return { resultId: current.resultId, status: current.status };
  });
}

export function handle({ c, method, url, body }, storage, trace, request, connection) {
  const instructions = url.pathname === base + '/instructions';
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
          tasks: tasks.map((task) => ({
            ...task,
            ...selection(project, task.id),
            canSetRules: Boolean(project.tasks?.some((row) => row.id === task.id)),
          })),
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
        results: history(project, taskId, new Set(visible.map((i) => i.id))),
        instructions: visible,
        hiddenCount: stored.length - visible.length,
      };
    }
    const key = process.env.ANTHROPIC_API_KEY;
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
    if (instructions && body.action === 'check') {
      const record = find(data.instructions, body.id);
      if (record.taskId !== body.taskId) throw new Error('タスクが一致しません。');
      assertStoredInstructionSafe(record);
      if (Array.isArray(body.changes))
        for (const change of body.changes) checkPolicyPath(required(change?.path));
      return checkChanges(record.policy, body.changes);
    }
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
