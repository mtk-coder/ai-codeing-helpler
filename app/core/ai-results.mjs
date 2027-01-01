import { createHash } from 'node:crypto';
import { lstatSync, realpathSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertCreatable, checkPathName, maxTargets, requireScope } from './new-file.mjs';
import { checkChanges, validatePolicy } from './ai-rules.mjs';
import { digest } from './patch.mjs';
import { UnsettledError } from './working-tree.mjs';
import { assertBase, context, git, gitHead, resume } from '../integrations/git.mjs';
import { checkText, checkPolicyPath } from '../integrations/claude.mjs';
import { chosen, ensure, fingerprint, validateSnapshot, generated } from './chat-plan.mjs';

import { verifyReport } from '../services/review/tools.mjs';
import { documentsVersion } from '../services/ai-rules/references.mjs';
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
  checkPathName(path);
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

// Git の blob と同じハッシュを計算し、ファイルごとに Git を起動せず内容を照合する。
function blobId(bytes, id) {
  return createHash(id.length === 64 ? 'sha256' : 'sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex');
}

// 全ファイル指定でも、個別選択と同じ保護を通った追跡ファイルだけを返す。
// AI には除外した名前も渡さない。利用者には、選択一覧でも見える名前だけを示す。
function wholeFiles(root, tree, deniedPaths) {
  const base = new Map();
  for (const row of git(root, ['ls-tree', '-r', '-z', tree]).split('\0')) {
    const match = /^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/u.exec(row);
    if (match) base.set(match[2], match[1]);
  }
  const files = [];
  const excludedPaths = [];
  let excluded = 0;
  for (const row of git(root, ['ls-files', '--stage', '-z']).split('\0')) {
    if (!row) continue;
    let visible;
    try {
      const [, blob, path] = /^100(?:644|755) ([a-f0-9]+) 0\t(.+)$/u.exec(row);
      if (base.get(path) !== blob) stale();
      checkChanges({ allowedPaths: [path], deniedPaths, maxFiles: 1, maxLines: 1 }, [
        { path, added: 0, removed: 0 },
      ]);
      const full = safeFile(root, path);
      visible = path;
      const bytes = readFileSync(full);
      let text = new TextDecoder('utf8', { fatal: true }).decode(bytes);
      if (blobId(bytes, blob) !== blob) {
        const raw = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes);
        if (blobId(Buffer.from(raw.replaceAll('\r\n', '\n')), blob) !== blob) stale();
        text = text.replaceAll('\r\n', '\n');
      }
      checkText(text);
      files.push({ path, text });
    } catch {
      excluded++;
      if (visible) excludedPaths.push(visible);
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, excluded, excludedPaths };
}

const isWhole = (row) => row.targetScope === 'all' && row.chatStage === 'compare';
// 新規ファイルは本文がないことも版に含める。作成済み・除外対象なら照合を止める。
function newFiles(root, paths) {
  assertCreatable(root, paths);
  return new Map(paths.map((path) => [path, { path, text: '', newFile: true }]));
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
  const { newPaths = [] } = row;
  ensure(row.analysisId === analysis.id && row.targetPaths.length > 0);
  let files;
  if (isWhole(row)) {
    const wanted = new Set(row.targetPaths);
    ensure(analysis.scope === 'all');
    files = wholeFiles(root, base.tree, []).files.filter((f) => wanted.has(f.path));
    ensure(files.length === wanted.size);
  } else {
    ensure(row.targetPaths.length <= maxTargets);
    const created = newFiles(root, newPaths);
    files = row.targetPaths.map((path) => {
      if (created.has(path)) return created.get(path);
      ensure(
        row.targetScope === 'all'
          ? analysis.scope === 'all'
          : analysis.direct.some((d) => !d.newFile && d.file === path),
      );
      return source(root, base.tree, path);
    });
  }
  ensure(
    row.targetVersion === fingerprint([project.id, row.taskId, analysis.id, base, root, files]),
  );
  return files;
}

// 影響範囲が未選択の依頼で、対象にできる全ファイルと除外件数を確定する。
export function snapshotWhole(project, taskId, deniedPaths = []) {
  const task = project.tasks?.find((t) => t.id === taskId);
  const analysis = project.impacts?.[taskId];
  if (!task || !analysis?.id || analysis.scope !== 'all' || analysis.stepId !== task.stepId)
    stale();
  let result;
  try {
    const repo = context(project.directory);
    if (repo.root !== analysis.root || realpathSync(project.directory) !== repo.root) stale();
    assertBase(repo, analysis, resume.whole);
    const { files, ...protection } = wholeFiles(repo.root, analysis.base.tree, deniedPaths);
    const targetVersion = digest(
      JSON.stringify([project.id, taskId, analysis.id, analysis.base, repo.root, files]),
    );
    result = {
      analysisId: analysis.id,
      targetVersion,
      targetPaths: files.map((f) => f.path),
      files,
      ...protection,
    };
  } catch (error) {
    if (error instanceof UnsettledError) throw error;
    stale();
  }
  if (!result.files.length)
    throw new Error('対象にできる追跡ファイルがありません。Git 管理と除外条件を確認してください。');
  return result;
}

// 保存した照合・生成記録と同じ範囲で版を取り直す。
export function snapshotRow(project, row, policy) {
  return isWhole(row)
    ? snapshotWhole(project, row.taskId, policy.deniedPaths)
    : snapshotTargets(project, row.taskId, policy, row.targetPaths, row);
}

export function snapshotTargets(
  project,
  taskId,
  policy,
  paths,
  { newPaths = [], targetScope } = {},
) {
  const whole = targetScope === 'all';
  const task = project.tasks?.find((t) => t.id === taskId);
  const analysis = project.impacts?.[taskId];
  if (
    !task ||
    !analysis?.id ||
    analysis.stepId !== task.stepId ||
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > maxTargets ||
    new Set(paths).size !== paths.length ||
    newPaths.some((path) => !paths.includes(path)) ||
    (whole && analysis.scope !== 'all')
  )
    stale();
  requireScope(!newPaths.length || policy.allowNewFiles === true);
  const targetPaths = [...paths].sort();
  checkChanges(
    policy,
    targetPaths.map((path) => ({ path, added: 0, removed: 0 })),
  );
  if (
    !whole &&
    targetPaths.some(
      (path) =>
        !newPaths.includes(path) && !analysis.direct.some((t) => !t.newFile && t.file === path),
    )
  )
    stale();
  try {
    const repo = context(project.directory);
    if (repo.root !== analysis.root || realpathSync(project.directory) !== repo.root) stale();
    assertBase(repo, analysis, resume.analysis);
    const created = newFiles(repo.root, newPaths);
    const files = targetPaths.map(
      (path) => created.get(path) ?? source(repo.root, analysis.base.tree, path),
    );
    const targetVersion = digest(
      JSON.stringify([project.id, taskId, analysis.id, analysis.base, repo.root, files]),
    );
    return { analysisId: analysis.id, targetVersion, targetPaths, files };
  } catch (error) {
    if (error.failure === 'scope' || error instanceof UnsettledError) throw error;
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
    ...(row.newPaths ? { newPaths: [...row.newPaths] } : {}),
    ...(row.candidateImpact ? { candidateImpact: structuredClone(row.candidateImpact) } : {}),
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
  // 添付資料も、照合時に確認した版のまま承認する。
  if (row.materials)
    ensure(documentsVersion(project, row.materials.sourceIds) === row.materials.documents);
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
    // 追加の条件がない記録の封印値は従来の形式を維持する。
    ...(row.newPaths || row.candidateImpact || row.materials
      ? [[row.targetScope, row.newPaths, row.candidateImpact, row.materials]]
      : []),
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
  const now = snapshotRow(project, row, record.policy);
  if (now.analysisId !== row.analysisId || now.targetVersion !== row.targetVersion) stale();
}
