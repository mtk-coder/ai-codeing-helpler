import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { validatePolicy, checkChanges } from '../core/ai-rules.mjs';

const require = createRequire(import.meta.url);
const base = '/api/ai-rules';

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
  Object.assign(item, { title, text });
  if (action === 'create') items.push(item);
  trace.upsertRecord(project, { id: item.id, title, specIds: [] });
  return item;
}

function instruct(project, data, task, input, trace) {
  const { ai, ruleIds, templateId, action } = input;
  if (!['Codex', 'Claude'].includes(ai)) throw new Error('AIを選択してください。');
  if (!Array.isArray(ruleIds) || !ruleIds.length || new Set(ruleIds).size !== ruleIds.length)
    throw new Error('適用する規約を重複なく選択してください。');
  const rules = ruleIds.map((id) => find(data.rules, id));
  const template = find(data.templates, templateId);
  const { allowedPaths, deniedPaths, maxFiles, maxLines } = input.policy ?? {};
  const policy = { allowedPaths, deniedPaths, maxFiles, maxLines };
  validatePolicy(policy);
  const instruction = [
    template.text,
    'タスク ' + task.id + ' ' + task.title,
    required(input.request),
    ...rules.map((rule) => '規約 ' + rule.title + '\n' + rule.text),
    '許可（末尾 / は配下全体） ' + JSON.stringify(allowedPaths),
    '禁止（許可より優先） ' + JSON.stringify(deniedPaths),
    '上限 ' + maxFiles + ' ファイル、追加と削除の合計 ' + maxLines + ' 行',
  ].join('\n\n');
  // 本文を二重送信せず、確認した内容と選択先を再生成時に照合する。
  const previewId = createHash('sha256')
    .update(
      JSON.stringify([
        project.id,
        task.id,
        task.specIds,
        ai,
        ruleIds,
        templateId,
        policy,
        instruction,
      ]),
    )
    .digest('hex');
  if (action === 'preview') {
    const recordBody = { ...input, action: 'record', previewId };
    // 共通サーバーの通常 POST 上限。AI に渡す前に記録リクエストのサイズを検査する。
    if (Buffer.byteLength(JSON.stringify(recordBody)) > 4096)
      throw new Error('記録できる長さを超えています。依頼やパスを短くしてください。');
    return { instruction, previewId };
  }
  if (action !== 'record' || input.previewId !== previewId || 'instruction' in input)
    throw new Error('指示を再確認してください。');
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

export function handle({ c, method, url, body }, storage, trace) {
  const instructions = url.pathname === base + '/instructions';
  if ((!instructions && url.pathname !== base) || !['GET', 'POST'].includes(method)) return;
  storage ??= require('../storage/projects.mjs');
  function run(db) {
    const project = find(db.projects, db.activeProjectId);
    const data = project.aiRules ?? { rules: [], templates: [], instructions: [] };
    const tasks = project.records.filter((record) => record.id.startsWith('TASK-'));
    if (method === 'GET') {
      if (!instructions)
        return {
          projectId: project.id,
          name: project.name,
          tasks,
          rules: data.rules,
          templates: data.templates,
        };
      const taskId = required(url.searchParams.get('taskId'));
      return {
        projectId: project.id,
        instructions: data.instructions.filter((item) => item.taskId === taskId),
      };
    }
    if (body?.projectId !== project.id) throw new Error('作業対象を再確認してください。');
    trace ??= require('../core/trace.mjs');
    if (instructions && body.action === 'check') {
      const record = find(data.instructions, body.id);
      if (record.taskId !== body.taskId) throw new Error('タスクが一致しません。');
      return checkChanges(record.policy, body.changes);
    }
    const result = instructions
      ? instruct(project, data, find(tasks, body.taskId), body, trace)
      : edit(project, data, body, trace);
    project.aiRules = data;
    return result;
  }
  if (method === 'GET' || (instructions && ['preview', 'check'].includes(body?.action)))
    return run(storage.readProjects(c));
  return storage.updateProjects(c, run);
}
