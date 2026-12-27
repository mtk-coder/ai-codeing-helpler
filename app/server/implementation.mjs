import { statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { context, assertBase, git, snapshot } from '../integrations/git.mjs';
import { digest, normalizePatch } from '../core/patch.mjs';
import { describe, partition } from '../services/review/blocks.mjs';
import { impact } from '../services/review/impact.mjs';

async function dependencies() {
  const trace = await import(new URL('../core/trace.mjs', import.meta.url));
  const storage = await import(new URL('../storage/projects.mjs', import.meta.url));
  let checkChanges;
  try {
    ({ checkChanges } = await import(new URL('../core/ai-rules.mjs', import.meta.url)));
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  }
  return { ...trace, ...storage, checkChanges };
}

function references(project, taskId, { instructionId, checklistId }) {
  const instruction = project.aiRules?.instructions?.find(
    (i) => i.id === instructionId && i.taskId === taskId,
  );
  const checklist = project.checklists?.find(
    (c) => c.id === checklistId && c.purpose === 'implementation' && !c.deletedAt && !c.deleted,
  );
  if (!instruction?.policy || !instruction.instruction || !instruction.ai)
    throw new Error('AI 指示または変更規約を参照できません。');
  if (!checklist) throw new Error('実装観点表を参照できません。');
  return structuredClone({ instruction, checklist });
}

function changes(c, patch) {
  if (/^(?:rename |copy |similarity |dissimilarity |old mode |new mode )/m.test(patch))
    throw new Error('改名・コピー・モード変更は分けてください。');
  git(c.root, ['apply', '--index', '--check', '--whitespace=nowarn', '-'], patch);
  return gitStats(c, patch);
}
function gitStats(c, patch) {
  const paths = new Set();
  return git(c.root, ['apply', '--numstat', '-z', '-'], patch)
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const match = /^(\d+)\t(\d+)\t([^\t\r\n]+)$/.exec(line);
      if (!match || paths.has(match[3])) throw new Error('変更ファイルを一意に特定できません。');
      paths.add(match[3]);
      return { path: match[3], added: Number(match[1]), removed: Number(match[2]) };
    });
}

function assertAnalyzed(analysis, files) {
  const targets = new Set(analysis.direct.map((t) => t.file));
  const missing = files.filter((f) => !targets.has(f.path));
  if (missing.length)
    throw new Error(
      '変更対象を追加して再分析してください。対象外: ' + missing.map((f) => f.path).join(', '),
    );
}

function proposal(c, project, task, body, tools) {
  const { instructionId, checklistId, annotations } = body;
  const refs = references(project, task.id, body);
  const analysis = project.impacts?.[task.id];
  if (!analysis?.id || analysis.stepId !== task.stepId || analysis.root !== c.root)
    throw new Error('先に影響範囲を分析してください。');
  assertBase(c, analysis);
  if (typeof body.patch !== 'string' || !Array.isArray(annotations))
    throw new Error('差分と観点の説明が必要です。');
  const patch = normalizePatch(Buffer.from(body.patch));
  const files = changes(c, patch);
  if (!files.length) throw new Error('変更ファイルがありません。');
  assertAnalyzed(analysis, files);
  const blocks = describe(
    patch,
    annotations.map((a) => a.reason),
  );
  blocks.forEach((block, i) => {
    const { itemId } = annotations[i];
    if (!refs.checklist.items.some((item) => item.id === itemId))
      throw new Error('実装観点の項目が一致しません。');
    block.itemId = itemId;
  });
  const record = {
    id: tools.createId('CHANGE'),
    title: task.title,
    specIds: task.specIds ?? [],
    taskId: task.id,
    stepId: task.stepId,
    planId: task.planId,
    instructionId,
    checklistId,
    ...refs,
    impact: analysis,
    base: analysis.base,
    patch,
    digest: digest(patch),
    blocks,
    files,
    status: 'proposed',
    approvals: [],
    proposedAt: new Date().toISOString(),
  };
  for (const previous of project.records) {
    if (
      previous.id.startsWith('CHANGE-') &&
      previous.taskId === task.id &&
      previous.status === 'proposed'
    )
      previous.status = 'superseded';
  }
  tools.upsertRecord(project, record);
  tools.linkRecords(project, { fromId: task.id, toId: record.id, relation: 'proposes' });
  for (const [fromId, relation] of [
    [instructionId, 'instructs'],
    [checklistId, 'guides'],
  ]) {
    if (project.records.some((r) => r.id === fromId))
      tools.linkRecords(project, { fromId, toId: record.id, relation });
  }
  return record;
}

// タスク管理の progress と同じく、同一計画で done の先行タスクだけを完了とする。
function dependencyCheck(tasks) {
  const done = new Map(tasks.filter((t) => t.status === 'done').map((t) => [t.id, t.planId]));
  return (task) =>
    (task.dependsOn ?? []).filter((id) => !done.has(id) || done.get(id) !== task.planId);
}

function approve(c, project, task, body, tools) {
  const record = project.records.find((r) => r.id === body.changeId && r.id.startsWith('CHANGE-'));
  if (
    body.approved !== true ||
    !record ||
    record.status !== 'proposed' ||
    record.taskId !== task.id ||
    record.impact.root !== c.root ||
    record.stepId !== task.stepId ||
    record.planId !== task.planId ||
    record.digest !== body.digest ||
    digest(record.patch) !== body.digest
  )
    throw new Error('工程・提案・差分を再確認して明示的に承認してください。');
  if (!record.impact.id || record.impact.id !== project.impacts?.[task.id]?.id)
    throw new Error('影響分析が更新されました。最新の分析に基づいて再提案してください。');
  // updateProjects がロック取得後に読み直したタスクで、部分承認のたびに確認する。
  const blockedBy = dependencyCheck(project.tasks)(task);
  if (blockedBy.length)
    throw new Error('先行作業が未完了です。先行タスク ID: ' + blockedBy.join(', '));
  const { accepted, pending, reasons } = partition(record.patch, record.blocks, body.blockIds);
  const selected = record.blocks.filter((b) => body.blockIds.includes(b.id));
  const remaining = record.blocks.filter((b) => !body.blockIds.includes(b.id));
  const blocks = pending
    ? describe(pending, reasons).map((b, i) => ({ ...b, itemId: remaining[i].itemId }))
    : [];
  assertBase(c, record);
  const files = changes(c, accepted);
  const pendingFiles = pending ? gitStats(c, pending) : [];
  assertAnalyzed(record.impact, [...files, ...pendingFiles]);
  try {
    const refs = references(project, task.id, record);
    if (
      !isDeepStrictEqual(refs.instruction, record.instruction) ||
      !isDeepStrictEqual(refs.checklist, record.checklist) ||
      selected.some((b) => !refs.checklist.items.some((item) => item.id === b.itemId))
    )
      throw new Error('AI 指示または実装観点が変更されました。');
    if (typeof tools.checkChanges !== 'function') throw new Error('変更規約を検証できません。');
    tools.checkChanges(record.instruction.policy, files);
  } catch (error) {
    // updateProjects の保存後に API エラーへ変換し、保留理由を失わない。
    record.blockedReason = error.message;
    return { blockedReason: error.message };
  }
  git(c.root, ['apply', '--index', '--whitespace=nowarn', '-'], accepted);
  delete record.blockedReason;
  record.approvals.push({
    changeId: record.id,
    digest: record.digest,
    stepId: record.stepId,
    checklistId: record.checklistId,
    blocks: selected,
    files,
    appliedAt: new Date().toISOString(),
  });
  if (pending) {
    record.base = snapshot(c);
    Object.assign(record, { patch: pending, digest: digest(pending), blocks });
    record.files = pendingFiles;
  } else record.status = 'applied';
  return record;
}

export async function handle({ c, method, url, body }, injected) {
  if (method === 'GET' && url.pathname === '/api/implementation') {
    const tools = injected ?? (await dependencies());
    const db = tools.readProjects(c);
    const project = db.projects.find((p) => p.id === db.activeProjectId);
    if (!project) throw new Error('プロジェクトを選択してください。');
    const tasks = project.tasks ?? [];
    const blockedBy = dependencyCheck(tasks);
    return {
      projectId: project.id,
      name: project.name,
      tasks: tasks.map((task) => ({ ...task, blockedBy: blockedBy(task) })),
      instructions: project.aiRules?.instructions ?? [],
      checklists: (project.checklists ?? []).filter(
        (c) => c.purpose === 'implementation' && !c.deletedAt && !c.deleted,
      ),
      changes: project.records.filter((r) => r.id.startsWith('CHANGE-')),
      impacts: project.impacts ?? {},
    };
  }
  if (method !== 'POST' || !/^\/api\/implementation\/(impact|propose|apply)$/.test(url.pathname))
    return;
  const tools = injected ?? (await dependencies());
  const result = tools.updateProjects(c, (db) => {
    const project = db.projects.find((p) => p.id === body.projectId && p.id === db.activeProjectId);
    const task = project?.tasks?.find((r) => r.id === body.taskId && r.id.startsWith('TASK-'));
    if (!task) throw new Error('対象プロジェクトとタスクを確認してください。');
    const plan = project.plans?.find((p) => p.id === task.planId);
    if (
      task.stepId !== null &&
      !plan?.steps.some((step) => step.id === task.stepId && step.id.startsWith('STEP-'))
    )
      throw new Error('計画の工程が見つかりません。');
    const repo = context(project.directory);
    // Windows の短縮名・大文字小文字の違いを許し、サブディレクトリは拒否する。
    const directory = statSync(project.directory, { bigint: true });
    const root = statSync(repo.root, { bigint: true });
    if (directory.dev !== root.dev || directory.ino !== root.ino)
      throw new Error('プロジェクトには Git ルートを指定してください。');
    if (url.pathname.endsWith('/impact')) {
      const report = { ...impact(repo, body.targets), id: tools.createId('IMPACT') };
      (project.impacts ??= {})[task.id] = {
        ...report,
        stepId: task.stepId,
        root: repo.root,
        base: snapshot(repo),
      };
      return report;
    }
    return url.pathname.endsWith('/propose')
      ? proposal(repo, project, task, body, tools)
      : approve(repo, project, task, body, tools);
  });
  if (result.blockedReason) throw new Error(result.blockedReason);
  return result;
}
