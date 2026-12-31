import { lstatSync, realpathSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkChanges, validatePolicy } from './ai-rules.mjs';
import { digest } from './patch.mjs';
import { assertBase, context, git, gitHead } from '../integrations/git.mjs';
import { checkPublic, checkText, checkPolicyPath } from '../integrations/claude.mjs';
import { chosen, ensure, fingerprint, validateSnapshot, generated } from './chat-plan.mjs';

import { verifyReport } from '../services/review/tools.mjs';
export function assertStoredPolicySafe(policy) {
  try {
    validatePolicy(policy);
    for (const path of [...policy.allowedPaths, ...policy.deniedPaths]) checkPolicyPath(path);
  } catch {
    throw new Error('保存済みの指示のパスを安全に確認できません。');
  }
}

export const taskUuid =
  /^TASK-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function manualPolicyText({ allowedPaths, deniedPaths, maxFiles, maxLines }) {
  return [
    '許可（末尾 / は配下全体） ' + JSON.stringify(allowedPaths),
    '禁止（許可より優先） ' + JSON.stringify(deniedPaths),
    '上限 ' + maxFiles + ' ファイル、追加と削除の合計 ' + maxLines + ' 行',
  ].join('\n\n');
}

export function assertStoredInstructionSafe(record) {
  try {
    const { taskId, policy, instruction } = record;
    assertStoredPolicySafe(policy);
    if (typeof instruction !== 'string' || !instruction.isWellFormed()) throw new Error();
    // パス専用の検査を通った規約と完全一致する末尾だけを分離する。
    const suffix = '\n\n' + manualPolicyText(policy);
    let text = instruction.endsWith(suffix) ? instruction.slice(0, -suffix.length) : instruction;
    if (!text.trim()) throw new Error();
    // 旧版の組立済み本文では保存済みIDと一致する定型欄を1回だけ区別する。
    // 依頼や規約に同じIDを複写した場合は、残ったIDも通常どおり検査する。
    if (typeof taskId === 'string' && taskUuid.test(taskId))
      text = text.replace('\n\nタスク ' + taskId + ' ', '\n\nタスク ');
    checkText(text);
  } catch {
    throw new Error('保存済みの指示本文またはパスを安全に確認できません。');
  }
}

export function safeStoredInstructionForDisplay(instruction) {
  try {
    assertStoredInstructionSafe(instruction);
    return structuredClone(instruction);
  } catch {
    return null;
  }
}

function stale() {
  throw new Error('作業対象・影響分析・規約・対象ファイルの版を確認してください。');
}

// 作業ツリー側は照合だけに使用し、送信内容は分析時の Git オブジェクトから読む。
function safeFile(root, path) {
  checkChanges({ allowedPaths: [path], deniedPaths: [], maxFiles: 1, maxLines: 1 }, [
    { path, added: 0, removed: 0 },
  ]);
  if (
    /(^|\/)(?:\.|id_(?:rsa|ed25519|ecdsa|dsa)|.*(?:vault|keyring|keystore))|\.(?:pem|key|crt|p12|pfx|jks|env|kdbx|der|p8|db|sqlite)$/i.test(
      path,
    )
  )
    stale();
  checkPublic(path);
  let full = root;
  for (const name of path.split('/')) {
    full = join(full, name);
    if (lstatSync(full).isSymbolicLink()) stale();
  }
  const stat = lstatSync(full);
  if (!stat.isFile() || stat.size > 128 * 1024 || stat.nlink !== 1 || realpathSync(full) !== full)
    stale();
  return full;
}

// 一覧はインデックスの通常ファイルに限定。本文は確認時にのみ照合する。
export function trackedFiles(project, paths) {
  try {
    const root = realpathSync(project.directory);
    if (lstatSync(project.directory).isSymbolicLink() || context(root).root !== root) stale();
    const entries = new Map();
    for (const row of git(root, ['ls-files', '--stage', '-z']).split('\0')) {
      const match = /^100(?:644|755) ([a-f0-9]+) 0\t(.+)$/u.exec(row);
      if (!match) continue;
      const [, blob, path] = match;
      if (paths && !paths.includes(path)) continue;
      try {
        safeFile(root, path);
        entries.set(path, blob);
      } catch {
        // 除外対象、リンク、削除済みのファイル名も返さない。
      }
    }
    if (!paths) return [...entries.keys()];
    if (entries.size !== paths.length) stale();
    return paths.map((path) => readSource(root, safeFile(root, path), path, entries.get(path)));
  } catch {
    stale();
  }
}

function source(root, tree, path) {
  const full = safeFile(root, path);
  const row = git(root, ['--literal-pathspecs', 'ls-tree', '-z', tree, '--', path]);
  const match = /^100(?:644|755) blob ([a-f0-9]+)\t(.+)\0$/u.exec(row);
  if (!match || match[2] !== path) stale();
  const index = git(root, ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', path]);
  if (index !== row.slice(0, 6) + ' ' + match[1] + ' 0\t' + path + '\0') stale();
  return readSource(root, full, path, match[1]);
}
function readSource(root, full, path, blob) {
  const { text, truncated } = gitHead(root, ['cat-file', 'blob', blob], 128 * 1024);
  const disk = new TextDecoder('utf8', { fatal: true }).decode(readFileSync(full));
  if (truncated || (disk !== text && disk.replaceAll('\r\n', '\n') !== text)) stale();
  checkText(text);
  return { path, text };
}

// MCP の読取時は作業ツリーに書き込む可能性のある status / write-tree を呼ばない。
export function checkedFiles(project, row) {
  const analysis = project.impacts[row.taskId];
  const { root, base } = analysis;
  ensure(
    root === project.directory &&
      realpathSync(root) === root &&
      /^[0-9a-f]{40,64}$/.test(base.tree),
  );
  ensure(
    row.analysisId === analysis.id && row.targetPaths.length > 0 && row.targetPaths.length <= 25,
  );
  const files = row.targetPaths.map((path) => {
    ensure(analysis.direct.some((d) => !d.newFile && d.file === path));
    return source(root, base.tree, path);
  });
  ensure(
    row.targetVersion === fingerprint([project.id, row.taskId, analysis.id, base, root, files]),
  );
  return files;
}

export function snapshotTargets(project, taskId, policy, paths) {
  const task = project.tasks?.find((t) => t.id === taskId);
  const analysis = project.impacts?.[taskId];
  if (
    !task ||
    !analysis?.id ||
    analysis.stepId !== task.stepId ||
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > 25 ||
    new Set(paths).size !== paths.length
  )
    stale();
  const targetPaths = [...paths].sort();
  checkChanges(
    policy,
    targetPaths.map((path) => ({ path, added: 0, removed: 0 })),
  );
  if (targetPaths.some((path) => !analysis.direct.some((t) => !t.newFile && t.file === path)))
    stale();
  try {
    const repo = context(project.directory);
    if (repo.root !== analysis.root || realpathSync(project.directory) !== repo.root) stale();
    assertBase(repo, analysis);
    const files = targetPaths.map((path) => source(repo.root, analysis.base.tree, path));
    const targetVersion = digest(
      JSON.stringify([project.id, taskId, analysis.id, analysis.base, repo.root, files]),
    );
    return { analysisId: analysis.id, targetVersion, targetPaths, files };
  } catch {
    stale();
  }
}

function metadata({ resultId, projectId, taskId, instructionId, ai, analysisId, targetVersion }) {
  return { resultId, projectId, taskId, instructionId, ai, analysisId, targetVersion };
}

function successful(project) {
  const instructions = new Map((project.aiRules?.instructions ?? []).map((i) => [i.id, i]));
  return (project.aiResults ?? []).filter((r) => {
    if (r.projectId !== project.id || r.status !== 'success' || !r.text) return false;
    const instruction = instructions.get(r.instructionId);
    return instruction?.taskId === r.taskId && safeStoredInstructionForDisplay(instruction);
  });
}

export function getAiResult(project, resultId) {
  const row = successful(project).find((r) => r.resultId === resultId);
  if (!row) return;
  const chat =
    resultId.startsWith('RESULT-CHAT-') ||
    'chatStage' in row ||
    'evidenceRequired' in row ||
    'comparisonId' in row;
  if (chat)
    ensure(
      row.evidenceRequired === true &&
        row.chatStage === 'generate' &&
        resultId.startsWith('RESULT-CHAT-'),
    );
  return {
    ...metadata(row),
    targetPaths: [...row.targetPaths],
    text: row.text,
    ...(chat ? { evidenceRequired: true } : {}),
  };
}

// 部分承認後のファイル版は実装支援が適用済みブロックを含めて検証する。
export function assertChatCandidateCurrent(db, { projectId, resultId }) {
  const project = db.projects.find((p) => p.id === projectId);
  ensure(
    db.activeProjectId === projectId && project && getAiResult(project, resultId)?.evidenceRequired,
  );
  const { row } = currentInstruction(project, resultId);
  const { comparisonId, candidateId } = row;
  const { row: review, candidate } = chosen(project, comparisonId, candidateId);
  const { snapshot } = review;
  const reviewed = project.aiRules.instructions.find((i) => i.id === review.instructionId);
  ensure(
    reviewed?.taskId === row.taskId &&
      instructionVersion(project, reviewed) === review.instructionVersion &&
      review.selectedResultId === resultId &&
      review.candidateId === candidateId &&
      row.binding === review.binding &&
      row.taskId === review.taskId &&
      snapshot.taskId === row.taskId &&
      snapshot.projectId === projectId,
  );
  validateSnapshot(db, snapshot);
  verifyReport(project, review, review);
  verifyReport(project, review, row);
  const { patch } = JSON.parse(row.text);
  const blocks = row.chatBlocks.map((b) => ({
    ...b,
    evidenceIds: b.evidenceIds.map(
      (id) => 'E' + (snapshot.evidence.findIndex((e) => e.id === id) + 1),
    ),
  }));
  const checked = generated(
    JSON.stringify({ candidateId, patch, blocks }),
    snapshot,
    candidate,
    candidateId,
  );
  ensure(checked.text === row.text && row.seal === candidateSeal(row, review));
  return structuredClone({ comparisonId, candidateId, snapshot, blocks: checked.blocks });
}

export function candidateSeal(row, review) {
  return fingerprint([
    metadata(row),
    row.targetPaths,
    row.instructionVersion,
    row.binding,
    row.comparisonId,
    review.comparisonHash,
    review.toolReport,
    row.candidateId,
    row.text,
    row.chatBlocks,
    row.toolReport,
  ]);
}

export function listAiResults(project, taskId) {
  return successful(project)
    .filter((r) => r.taskId === taskId)
    .map(metadata);
}

// 保存・再読込でオブジェクトのキー順が変わっても同じ版とする。
function orderedKeys(_, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]]),
  );
}

export function instructionVersion(project, record) {
  const { rules, templates } = project.aiRules;
  const task = project.records.find((r) => r.id === record.taskId);
  // 共通索引には依存先がない。先行タスクの完了状態は承認時に別途検査する。
  const ids = project.tasks?.find((t) => t.id === record.taskId)?.dependsOn;
  if (
    !task ||
    !Array.isArray(ids) ||
    ids.some((id) => typeof id !== 'string' || !id.trim()) ||
    new Set(ids).size !== ids.length
  )
    stale();
  // 旧版には送信時の依存先がないため、現在の値で補完して承認しない。
  return digest(
    JSON.stringify(
      [
        'instruction-v2',
        ...(project.toolSettings?[project.toolSettings.revision]:[]),
        record,
        record.ruleIds.map((id) => rules.find((r) => r.id === id)),
        templates.find((t) => t.id === record.templateId),
        { ...task, dependsOn: [...ids].sort() },
      ],
      orderedKeys,
    ),
  );
}

function currentInstruction(project, resultId) {
  const result = getAiResult(project, resultId);
  if (!result || !resultId) stale();
  const row = project.aiResults.find((r) => r.resultId === resultId);
  const record = project.aiRules?.instructions.find((r) => r.id === row.instructionId);
  if (
    !record ||
    record.taskId !== row.taskId ||
    record.ai !== row.ai ||
    instructionVersion(project, record) !== row.instructionVersion
  )
    stale();
  return { record, row };
}

// 部分承認後は取込側が適用済み差分を加味して Git の版を検査する。
export function assertAiInstructionCurrent(project, resultId) {
  currentInstruction(project, resultId);
}

export function assertAiResultCurrent(project, resultId) {
  const { record, row } = currentInstruction(project, resultId);
  const now = snapshotTargets(project, row.taskId, record.policy, row.targetPaths);
  if (now.analysisId !== row.analysisId || now.targetVersion !== row.targetVersion) stale();
}
