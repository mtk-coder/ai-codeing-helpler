import { claudeKey, claudeTicket } from '../../integrations/ai-session.mjs';
import { requireTool, requireAvailable, taskSourcesAllowed } from '../review/tools.mjs';
import { createHmac, randomBytes } from 'node:crypto';
import { validatePolicy } from '../../core/ai-rules.mjs';
import { digest } from '../../core/patch.mjs';
import { reviewCautions } from '../../core/secret-text.mjs';
import {
  snapshotTargets,
  instructionVersion,
  assertStoredInstructionSafe,
  taskUuid,
  manualPolicyText,
} from '../../core/ai-results.mjs';
import { codexMessage, endpoint as codexEndpoint } from '../../integrations/codex.mjs';
import {
  checkPolicyPath,
  checkText,
  endpoint as claudeEndpoint,
  message,
} from '../../integrations/claude.mjs';

export const instructionLimit = 1024 * 1024;

// 画面の識別は認証とは別。サーバー再起動や経路・段階変更後は再確認が必要。
const confirmationKey = randomBytes(32);
export const proof = (...fields) =>
  createHmac('sha256', confirmationKey).update(JSON.stringify(fields)).digest('hex');
const instructionPreview = (value) => proof('instructions', 'preview', value);
const instructionConfirmation = (value) => proof('instructions', 'send', value);

export function required(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('必須項目を入力してください。');
  return value;
}

export function find(items, id) {
  const item = items.find((entry) => entry.id === id);
  if (!item) throw new Error('指定した項目がありません。');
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

export function selection(project, taskId, input = {}) {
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

export function resolveRules(data, ruleIds) {
  if (!Array.isArray(ruleIds) || new Set(ruleIds).size !== ruleIds.length)
    throw new Error('適用する規約を重複なく選択してください。');
  return ruleIds.map((id) => find(data.rules, id));
}

// 確認を求める箇所を利用者が探せるよう、指示の材料を欄ごとに分ける。
export function reviewInstruction(data, task, { templateId, request }, ruleIds, extra = []) {
  const template = find(data.templates, templateId);
  return reviewCautions([
    ['依頼文', request],
    ['タスクの名称', task.title],
    ['作業内容', task.description ?? ''],
    ['雛形「' + template.title + '」', template.text],
    ...resolveRules(data, ruleIds).map((rule) => ['規約「' + rule.title + '」', rule.text]),
    ...extra,
  ]);
}
export const filePart = ({ path, text }) => ['ファイル ' + path, text];
// 画面を通さない送信でも、判断できない記述の確認を省けないようにする。
export function requireAcknowledged(rows, input) {
  if (rows.length && input.acknowledged !== true)
    throw new Error(
      '機密かどうかを判断できない記述があります。示された箇所を確認してから送信してください。',
    );
}

export function instruct(project, data, task, input, trace, client) {
  const { ai, templateId, action } = input;
  if (!taskSourcesAllowed(project, task.id))
    throw new Error('修正タスクの出典をTool設定で許可してください。');
  for (const name of ['get_task', 'get_rules', 'get_template', 'get_scope'])
    requireTool(project, name);
  if (['providerPreview', 'send'].includes(action)) requireAvailable(project, task);
  if (input.historyId !== undefined || /^前案の文脈[\r\n]/.test(input.request))
    requireTool(project, 'get_history');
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
    ...(task.description ? ['作業内容\n' + task.description] : []),
    required(input.request),
    ...rules.map((rule) => '規約 ' + rule.title + '\n' + rule.text),
  ];
  const prefix = prefixFor(task.id);
  checkText((issuedTask(project, task) ? prefixFor('') : prefix).join('\n\n'));
  const instruction = [...prefix, manualPolicyText(policy)].join('\n\n');
  // 本文を二重送信せず、確認した内容と選択先を再生成時に照合する。
  const previewId = instructionPreview(
    JSON.stringify([
      project.id,
      project.toolSettings?.revision,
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
    const confirmation = instructionConfirmation(
      JSON.stringify([
        previewId,
        version,
        target,
        endpoint,
        payload,
        client ? client.ticket() : claudeTicket(),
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
    const review = reviewInstruction(data, task, input, ruleIds, files.map(filePart));
    if (action === 'providerPreview') {
      if (
        Buffer.byteLength(
          JSON.stringify({ ...input, action: 'send', confirmation, approved: true }),
        ) > instructionLimit
      )
        throw new Error('送信操作の JSON は 1 MiB までです。依頼やパスを短くしてください。');
      return {
        endpoint,
        payload: review.hidden(payload),
        confirmation,
        ...target,
        ...(review.rows.length ? { cautions: review.rows } : {}),
      };
    }
    if (input.approved !== true || input.confirmation !== confirmation)
      throw new Error('送信内容を再確認してください。');
    requireAcknowledged(review.rows, input);
    if (!client && !claudeKey()?.trim())
      throw new Error('サーバーの Claude API キーが未設定です。');
    const record = saveInstruction(project, data, task, resolved, trace, policy, actual);
    // 直接送信は参照用。結果の削除後も手動差分への転用を許さない。
    record.directOnly = true;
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
      toolRevision: project.toolSettings?.revision ?? 0,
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
    const { rows: cautions } = reviewInstruction(data, task, input, ruleIds);
    return {
      instruction,
      previewId,
      ruleIds,
      ruleSource,
      ...(cautions.length ? { cautions } : {}),
    };
  }
  if (action !== 'record' || input.previewId !== previewId || 'instruction' in input)
    throw new Error('指示を再確認してください。');
  return saveInstruction(project, data, task, resolved, trace, policy, instruction);
}

export function saveInstruction(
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
