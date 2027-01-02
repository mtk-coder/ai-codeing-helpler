import { localRows } from '../services/review/next-task.mjs';
import { dashboard } from './dashboard.mjs';
import { claudeKey } from '../integrations/ai-session.mjs';
import { renewCases, selectionConditions } from '../services/testing/current.mjs';
import { callTool } from '../services/ai-rules/chat.mjs';
import { runChecks, runnerCurrent } from '../services/testing/runner.mjs';
import { settings, requireTool, requireAvailable, testsFor } from '../services/review/tools.mjs';
import { parseResponse, expectedTargets } from '../services/review/ai-result.mjs';
import { overview as inspectionOverview, renewInspections } from '../services/inspection/checklists.mjs';
import { validatePolicy } from '../core/ai-rules.mjs';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { absent } from '../core/new-file.mjs';
import { context, assertBase, git, snapshot, unsettledCaution } from '../integrations/git.mjs';
import { digest, normalizePatch } from '../core/patch.mjs';
import { describe, partition } from '../services/review/blocks.mjs';
import { selection } from '../services/projects/git-selection.mjs';
import { approvalSignoffs, index, readName, sign } from '../services/projects/signoffs.mjs';
import { impact, wholeImpact } from '../services/review/impact.mjs';
import { checkChatEvidence } from '../services/review/chat-evidence.mjs';

// 結果参照モジュール未導入の手動登録でも、規約のパスと指示本文を別々に検査する。
function checkManualText(text) {
  const key = claudeKey();
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    !text.isWellFormed() ||
    (key && text.includes(key)) ||
    /(?![\t\n\r])\p{Cc}|[\p{Cf}\ufffd]|bearer\s|BEGIN .*KEY|sk-[\w-]{8}|gh[pousr]_|github_pat_|AKIA[A-Z0-9]{16}|ASIA[A-Z0-9]{16}|AIza[\w-]{30}|xox[baprs]-|:\/\/[^/\s]+:[^/\s]+@|[a-zA-Z0-9+/=_-]{48,}|(?:password|passwd|secret|token|api[_. -]?key|authorization|cookie|private[_. -]?key|credentials?|パスワード|秘密鍵|認証情報)\s*=/iu.test(
      text,
    )
  )
    throw new Error('指示を確認してください。');
}

const manualPolicy = {
  assertStoredPolicySafe(policy) {
    validatePolicy(policy);
    for (const path of [...policy.allowedPaths, ...policy.deniedPaths]) checkManualText(path);
  },
  assertStoredInstructionSafe({ instruction, taskId }) {
    // TASK-UUID の SK- を鍵と誤判定しない。検査用の本文から生成欄の一致分だけを除く。
    const issued =
      /^TASK-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(taskId);
    checkManualText(
      issued ? instruction.replace('\n\nタスク ' + taskId + ' ', '\n\nタスク ') : instruction,
    );
  },
  safeStoredInstructionForDisplay(instruction) {
    return structuredClone(instruction);
  },
};

async function dependencies() {
  const trace = await import(new URL('../core/trace.mjs', import.meta.url));
  const storage = await import(new URL('../storage/projects.mjs', import.meta.url));
  let checkChanges;
  try {
    ({ checkChanges } = await import(new URL('../core/ai-rules.mjs', import.meta.url)));
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  }
  let results;
  const url = new URL('../core/ai-results.mjs', import.meta.url);
  try {
    results = await import(url);
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || error.url !== url.href) throw error;
    results = manualPolicy;
  }
  let validateChatEvidence;
  const evidence = new URL('../services/consistency/chat-evidence.mjs', import.meta.url);
  try {
    ({ validateChatEvidence } = await import(evidence));
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || error.url !== evidence.href) throw error;
  }
  return { ...trace, ...storage, checkChanges, ...results, validateChatEvidence };
}

function displayInstruction(tools, instruction) {
  try {
    tools.assertStoredPolicySafe(instruction.policy);
    tools.assertStoredInstructionSafe(instruction);
    return tools.safeStoredInstructionForDisplay(instruction);
  } catch {
    return null;
  }
}

function checkedInstruction(tools, instruction) {
  const copy = displayInstruction(tools, instruction);
  if (copy) return copy;
  throw new Error('保存済みの指示本文または規約パスを確認できません。指示を作り直してください。');
}

function implementationTables(project) {
  const { checklists, taskChecklists } = inspectionOverview(project);
  return checklists.filter((table) => {
    if (table.purpose !== 'implementation') return false;
    // 紐付け対応後は観点表側で絞り込み済み。旧 overview は未加工の全件を返す。
    if (Array.isArray(taskChecklists)) return true;
    return (
      !table.deleted &&
      !table.deletedAt &&
      !project.retiredChecklistIds?.includes(table.id) &&
      (!table.projectId || table.projectId === project.id)
    );
  });
}

function references(project, taskId, { instructionId, checklistId }) {
  const instruction = project.aiRules?.instructions?.find(
    (i) => i.id === instructionId && i.taskId === taskId,
  );
  const checklist = implementationTables(project).find((table) => table.id === checklistId);
  if (!instruction?.policy || !instruction.instruction || !instruction.ai)
    throw new Error('AI 指示または変更規約を参照できません。');
  if (!checklist) throw new Error('実装観点表を参照できません。');
  return { instruction, checklist };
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

// 範囲を選ばない依頼と新規ファイルは、採用した案の対象で調べた影響を使う。
function impactOf(project, task, source) {
  return { ...project.impacts?.[task.id], ...source?.candidateImpact };
}

function sourceResult(project, task, ref, tools) {
  const result = tools.getAiResult?.(project, ref.resultId);
  const paths = result?.targetPaths;
  if (
    !result ||
    ![result.resultId, result.targetVersion, result.analysisId, result.instructionId].every(
      (v) => typeof v === 'string' && v.trim(),
    ) ||
    result.resultId !== ref.resultId ||
    result.taskId !== task.id ||
    result.projectId !== project.id ||
    result.instructionId !== ref.instructionId ||
    result.ai !== ref.instruction.ai ||
    result.analysisId !== project.impacts?.[task.id]?.id ||
    !Array.isArray(paths) ||
    !paths.length ||
    new Set(paths).size !== paths.length
  )
    throw new Error('AI 結果の指示・タスク・分析・送信対象を確認してください。');
  assertAnalyzed(
    impactOf(project, task, result),
    paths.map((path) => ({ path })),
  );
  if (
    'id' in ref &&
    (ref.targetVersion !== result.targetVersion ||
      !isDeepStrictEqual(ref.targetPaths, paths) ||
      ref.responseDigest !== digest(result.text))
  )
    throw new Error('保存済みの AI 結果が変更されています。');
  return result;
}

function checkScope(tools, policy, files, paths) {
  if (files.some((f) => !paths.includes(f.path))) throw new Error('AI 送信対象外の変更です。');
  tools.checkChanges(policy, files);
}

function requiresReport(project, instructionId) {
  if (project.aiRules?.instructions.some((i) => i.id === instructionId && i.directOnly))
    return true;
  return project.aiResults?.some(
    (r) =>
      r.instructionId === instructionId &&
      ['chatStage', 'deliveryId', 'confirmation', 'endpoint', 'model', 'toolRevision'].some((key) =>
        Object.hasOwn(r, key),
      ),
  );
}
const missingReport = '直接送信の結果は参照専用です。実装チャットで必須検査を行ってください。';

function proposal(c, project, task, body, tools) {
  const { instructionId, checklistId } = body;
  let { annotations, patch: input } = body;
  let source;
  const { instruction, checklist } = references(project, task.id, body);
  if (!('resultId' in body) && requiresReport(project, instructionId))
    throw new Error('実装チャットは検査済みの結果 ID を指定してください。');
  const refs = {
    instruction: checkedInstruction(tools, instruction),
    checklist: structuredClone(checklist),
  };
  const analysis = project.impacts?.[task.id];
  if (!analysis?.id || analysis.stepId !== task.stepId || analysis.root !== c.root)
    throw new Error('先に影響範囲を分析してください。');
  assertBase(c, analysis);
  if ('resultId' in body) {
    if (
      Object.keys(body).some(
        (k) =>
          !['projectId', 'taskId', 'instructionId', 'resultId', 'checklistId', 'itemId'].includes(
            k,
          ),
      )
    )
      throw new Error('AI 結果は参照 ID と実装観点だけを指定してください。');
    if (project.records.some((r) => r.id.startsWith('CHANGE-') && r.resultId === body.resultId))
      throw new Error('この AI 結果は取込済みです。');
    source = sourceResult(
      project,
      task,
      { resultId: body.resultId, instructionId, ...refs },
      tools,
    );
    const parsed = parseResponse(source.text);
    input = parsed.patch;
    annotations = parsed.blocks.map(({ reason }) => ({ reason, itemId: body.itemId }));
  }
  if (typeof input !== 'string' || !Array.isArray(annotations))
    throw new Error('差分と観点の説明が必要です。');
  const patch = normalizePatch(Buffer.from(input));
  const files = changes(c, patch);
  if (!files.length) throw new Error('変更ファイルがありません。');
  const analyzed = impactOf(project, task, source);
  assertAnalyzed(analyzed, files);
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
    impact: analyzed,
    base: analysis.base,
    patch,
    digest: digest(patch),
    blocks,
    files,
    status: 'proposed',
    approvals: [],
    proposedAt: new Date().toISOString(),
  };
  if (source) {
    const { resultId, targetVersion, targetPaths, newPaths = [] } = source;
    if (newPaths.length && refs.instruction.policy.allowNewFiles !== true)
      throw new Error('新規ファイルの追加が許可されていません。許可して依頼し直してください。');
    const created = new Set(newPaths.map((path) => 'diff --git a/' + path + ' b/' + path));
    checkScope(tools, refs.instruction.policy, files, targetPaths);
    if (
      blocks.some((b) => (b.range === 'ファイル全体') !== created.has(b.file)) ||
      new Set(blocks.map((b) => b.id)).size !== blocks.length
    )
      throw new Error('AI 結果は既存ファイルの通常の編集と、許可した新規ファイルに限定してください。');
    expectedTargets(
      c.root,
      targetPaths,
      patch,
      files,
      undefined,
      undefined,
      undefined,
      undefined,
      newPaths,
    );
    tools.assertAiResultCurrent(project, source.resultId);
    Object.assign(record, {
      resultId,
      targetVersion,
      targetPaths: [...targetPaths],
      ...(newPaths.length ? { newPaths: [...newPaths] } : {}),
      responseDigest: digest(source.text),
    });
    requireAvailable(project, task);
    checkChatEvidence(tools.db, project, record, tools, true);
    if (!record.chatCandidate && requiresReport(project, instructionId))
      record.blockedReason = missingReport;
  }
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
  if (body.gitRoot !== c.root) throw new Error('Git の承認先を再確認してください。');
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
  // 保留理由を保存する前に、提案に複製された規約と現行の指示を別々に検査する。
  const visible = checkedInstruction(tools, record.instruction);
  const current = project.aiRules?.instructions?.find((i) => i.id === record.instructionId);
  if (current) checkedInstruction(tools, current);
  // updateProjects がロック取得後に読み直したタスクで、部分承認のたびに確認する。
  const blockedBy = dependencyCheck(project.tasks)(task);
  if (blockedBy.length)
    throw new Error('先行作業が未完了です。先行タスク ID: ' + blockedBy.join(', '));
  // 元の対象版は部分適用で変わるが、送信時の指示版は最後の承認まで固定する。
  // 版違いは blockedReason も書き込まず、ロック内の更新全体を中止する。
  if (
    !('resultId' in record) &&
    (record.responseDigest || record.sourceVersion || record.chatCandidate)
  )
    throw new Error('保存結果との対応を確認できません。再提案してください。');
  if (!record.chatCandidate && requiresReport(project, record.instructionId))
    throw new Error(missingReport);
  if ('resultId' in record) {
    if (typeof tools.assertAiInstructionCurrent !== 'function')
      throw new Error('AI 指示の版を確認できません。');
    tools.assertAiInstructionCurrent(project, record.resultId);
    requireAvailable(project, task);
    checkChatEvidence(tools.db, project, record, tools);
  }
  // ここから先は変更案の欄を書き換える。以前の版で始めた確認とテストの照合値を先に直す。
  renewInspections(project, record);
  renewCases(project, record);
  const { accepted, pending, reasons } = partition(record.patch, record.blocks, body.blockIds);
  const selected = record.blocks.filter((b) => body.blockIds.includes(b.id));
  const remaining = record.blocks.filter((b) => !body.blockIds.includes(b.id));
  const blocks = pending
    ? describe(pending, reasons).map((b, i) => ({ ...remaining[i], ...b }))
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
  let testReceipt;
  if ('resultId' in record) {
    const source = sourceResult(project, task, record, tools);
    const allFiles = [...record.approvals.flatMap((a) => a.files), ...files, ...pendingFiles];
    checkScope(tools, record.instruction.policy, allFiles, source.targetPaths);
    if (
      record.approvals.length &&
      (!Array.isArray(record.expectedTargets) ||
        record.expectedTargets.length !== source.targetPaths.length)
    )
      throw new Error('部分承認後の対象版を確認できません。');
    // 分割時も、実際に適用するブロックだけを現在の承認済み状態に重ね直す。
    const tests = testsFor(project, task.id);
    const candidate = tests.length || project.toolSettings?.runner ? new Map() : undefined;
    const nextTargets = expectedTargets(
      c.root,
      source.targetPaths,
      accepted,
      files,
      record.expectedTargets,
      candidate,
      record.chatCandidate ? selected : undefined,
      tests,
      source.newPaths,
    );
    if (candidate) {
      requireTool(project, 'run_tests');
      const { result: outcome, basis } = runChecks(project, tests, candidate);
      if (outcome.status !== 'passed') {
        const blockedReason =
          '選択範囲の動作試験で反映を停止しました。' + outcome.details.join(' / ');
        if (!project.toolSettings?.runner) throw new Error(blockedReason);
        record.lastTest = { ...outcome, basis, patchDigest: digest(accepted), targets: nextTargets };
        record.lastTest.conditions = selectionConditions(project, record, record.lastTest);
        return { blockedReason };
      }
      if (project.toolSettings?.runner) {
        const original = project.aiResults.find((r) => r.resultId === source.resultId);
        if (
          basis !== original?.toolReport?.basis ||
          !runnerCurrent(
            project,
            source.targetPaths.filter((_, i) => nextTargets[i] !== absent),
            basis,
          )
        )
          throw new Error('実行環境が変更されました。再照合してください。');
        assertBase(c, record);
        const latest = expectedTargets(
          c.root,
          source.targetPaths,
          accepted,
          files,
          record.expectedTargets,
          undefined,
          undefined,
          undefined,
          source.newPaths,
        );
        if (!isDeepStrictEqual(latest, nextTargets))
          throw new Error('検証中に対象が変更されました。');
        delete record.lastTest;
      }
      testReceipt = {
        ...outcome,
        ...(basis ? { basis } : {}),
        patchDigest: digest(accepted),
        targets: nextTargets,
        conditions: digest(
          JSON.stringify([project.id, task.id, source.resultId, project.toolSettings]),
        ),
      };
    }
    if (!record.approvals.length) tools.assertAiResultCurrent(project, record.resultId);
    record.expectedTargets = nextTargets;
  }
  git(c.root, ['apply', '--index', '--whitespace=nowarn', '-'], accepted);
  // core.autocrlf=input では、承認した CRLF の内容を Git が LF で書く。改行だけの違いなら実際の版を残す。
  for (const [i, path] of (record.expectedTargets ? record.targetPaths : []).entries()) {
    if (record.expectedTargets[i] === absent) continue;
    const raw = readFileSync(join(c.root, path));
    if (digest(raw.toString('utf8').replace(/\r?\n/g, '\r\n')) === record.expectedTargets[i])
      record.expectedTargets[i] = digest(raw);
  }
  delete record.blockedReason;
  const appliedAt = new Date().toISOString();
  const approval = { approval: record.approvals.length, digest: record.digest };
  sign(tools.db, project, 'approve', record.id, approval, appliedAt);
  record.approvals.push({
    ...(testReceipt ? { testReceipt } : {}),
    changeId: record.id,
    digest: record.digest,
    stepId: record.stepId,
    checklistId: record.checklistId,
    blocks: selected,
    ...(record.chatCandidate ? { pendingBlockIds: remaining.map((b) => b.id) } : {}),
    files,
    appliedAt,
  });
  if (pending) {
    record.base = snapshot(c);
    Object.assign(record, { patch: pending, digest: digest(pending), blocks });
    record.files = pendingFiles;
  } else record.status = 'applied';
  const signoffs = approvalSignoffs(index(project), record);
  return { ...record, instruction: visible, signoffs };
}

// 人が採用しないと判断したことだけを残す。変更案の状態は変えず、後から承認もできる。
function reject(db, project, task, body) {
  const record = project.records.find((r) => r.id === body.changeId && r.id.startsWith('CHANGE-'));
  if (
    record?.status !== 'proposed' ||
    record.taskId !== task.id ||
    typeof record.digest !== 'string' ||
    record.digest !== body.digest
  )
    throw new Error('変更案が更新されたか、承認待ちではありません。最新の変更案を確認してください。');
  const { rejections } = approvalSignoffs(index(project), record);
  if (rejections[0]?.digest === record.digest)
    throw new Error('この内容は、すでに却下として記録しています。');
  sign(db, project, 'reject', record.id, { digest: record.digest });
  const { id, resultId } = record;
  return { id, resultId, signoffs: approvalSignoffs(index(project), record) };
}

export async function handle({ c, method, url, body }, injected) {
  // ロック内の db をこの要求に限って共有する。注入元には保持しない。
  if (injected) injected = { ...injected };
  if (method === 'POST' && url.pathname === '/api/implementation/tools/call') {
    const tools = injected ?? (await dependencies());
    const db = tools.readProjects(c);
    if (
      c?.sqlite &&
      c.root &&
      db.projects.find((p) => p.id === db.activeProjectId)?.directory !== c.root
    )
      throw new Error('起動時の Git 対象と異なります。');
    try {
      return callTool(db, body.name, body.arguments);
    } catch {
      throw new Error('対象・根拠・検査結果または Tool設定を確認してください。');
    }
  }
  if (url.pathname === '/api/implementation/tools') {
    const tools = injected ?? (await dependencies());
    if (method === 'GET') return settings(tools.readProjects(c));
    if (method === 'POST' && body) return tools.updateProjects(c, (db) => settings(db, body));
    throw new Error('設定内容が必要です。');
  }
  if (method === 'GET' && url.pathname === '/api/implementation') {
    const tools = injected ?? (await dependencies());
    const db = tools.readProjects(c);
    const project = db.projects.find((p) => p.id === db.activeProjectId);
    if (!project) throw new Error('プロジェクトを選択してください。');
    const overview = url.search === '?dashboard';
    const tasks = overview ? localRows(project, project.tasks) : project.tasks ?? [];
    const records = overview ? localRows(project, project.records) : project.records;
    const blockedBy = dependencyCheck(tasks);
    const instructions = (project.aiRules?.instructions ?? [])
      .map((i) => displayInstruction(tools, i))
      .filter(Boolean);
    const find = index(project);
    const visibleIds = new Set(instructions.map((i) => i.id));
    return {
      projectId: project.id,
      selectionRevision: db.selectionRevision,
      gitRoot: selection(c, db).gitRoot,
      name: project.name,
      ...(overview ? { dashboard: dashboard(project) } : {}),
      tasks: tasks.map((task) => ({ ...task, blockedBy: blockedBy(task) })),
      aiResults: tasks.flatMap((task) =>
        (tools.listAiResults?.(project, task.id) ?? [])
          .filter(
            (r) =>
              r.projectId === project.id && r.taskId === task.id && visibleIds.has(r.instructionId),
          )
          .map(({ resultId, taskId, instructionId, ai, analysisId }) => ({
            resultId,
            taskId,
            instructionId,
            ai,
            analysisId,
          })),
      ),
      instructions,
      checklists: implementationTables(project),
      changes: records.flatMap((r) => {
        if (!r.id.startsWith('CHANGE-')) return [];
        const instruction = displayInstruction(tools, r.instruction);
        if (
          instruction &&
          r.status === 'proposed' &&
          !r.chatCandidate &&
          requiresReport(project, r.instructionId)
        )
          return [{ ...r, instruction, blockedReason: missingReport }];
        if (instruction && r.resultId && r.status === 'proposed') {
          try {
            checkChatEvidence(db, project, r, tools);
          } catch {
            const blockedReason =
              '候補・根拠または取込時の版を確認できません。再分析し、新しい結果で提案してください。';
            return [{ ...r, instruction, blockedReason }];
          }
        }
        return instruction ? [{ ...r, instruction }] : [];
      }),
      impacts: project.impacts ?? {},
      // 承認と却下の日時と名前。変更案の本体には足さず、ID ごとに分けて返す。
      signoffs: Object.fromEntries(
        records
          .filter((r) => r.id.startsWith('CHANGE-'))
          .map((r) => [r.id, approvalSignoffs(find, r)]),
      ),
      signer: readName(db),
    };
  }
  if (method !== 'POST' || !/^\/api\/implementation\/(impact|propose|apply|reject)$/.test(url.pathname))
    return;
  const tools = injected ?? (await dependencies());
  const result = tools.updateProjects(c, (db) => {
    const project = db.projects.find((p) => p.id === body.projectId && p.id === db.activeProjectId);
    tools.db = db;
    const task = project?.tasks?.find((r) => r.id === body.taskId && r.id.startsWith('TASK-'));
    if (!task) throw new Error('対象プロジェクトとタスクを確認してください。');
    if (
      /\/(?:apply|reject)$/.test(url.pathname) &&
      (!Number.isSafeInteger(body.selectionRevision) ||
        body.selectionRevision < 0 ||
        body.selectionRevision !== db.selectionRevision)
    )
      throw new Error('作業対象が変わりました。提案を再確認してください。');
    if (url.pathname.endsWith('/reject')) return reject(db, project, task, body);
    const plan = project.plans?.find((p) => p.id === task.planId);
    if (
      task.stepId !== null &&
      !plan?.steps.some((step) => step.id === task.stepId && step.id.startsWith('STEP-'))
    )
      throw new Error('計画の工程が見つかりません。');
    if (c?.sqlite && c.root && project.directory !== c.root)
      throw new Error('起動時の Git 対象と異なります。');
    const repo = context(project.directory);
    // Windows の短縮名・大文字小文字の違いを許し、サブディレクトリは拒否する。
    const directory = statSync(project.directory, { bigint: true });
    const root = statSync(repo.root, { bigint: true });
    if (directory.dev !== root.dev || directory.ino !== root.ino)
      throw new Error('プロジェクトには Git ルートを指定してください。');
    if (url.pathname.endsWith('/impact')) {
      requireTool(project, 'get_files');
      requireTool(project, 'analyze_impact');
      const whole = body.scope === 'all';
      if (body.scope !== undefined && (!whole || body.targets !== undefined))
        throw new Error('影響範囲のファイル、またはすべてのファイルのどちらかを指定してください。');
      const saved = project.impacts?.[task.id];
      // 同じ版の全ファイル指定は再利用し、送信確認だけで未承認の提案を失効させない。
      if (whole && saved?.scope === 'all' && saved.stepId === task.stepId && saved.root === repo.root) {
        try {
          assertBase(repo, saved);
          return saved;
        } catch {
          // 対象の版が変わったため、下で記録し直す。
        }
      }
      const report = {
        ...(whole ? wholeImpact() : impact(repo, body.targets)),
        id: tools.createId('IMPACT'),
      };
      const base = snapshot(repo);
      (project.impacts ??= {})[task.id] = {
        ...report,
        stepId: task.stepId,
        root: repo.root,
        base,
      };
      return { ...report, ...unsettledCaution(repo, base.status) };
    }
    return url.pathname.endsWith('/propose')
      ? proposal(repo, project, task, body, tools)
      : approve(repo, project, task, body, tools);
  });
  // 提案では参照専用の理由も返して画面に表示する。反映時の保留はエラー。
  if (url.pathname.endsWith('/apply') && result.blockedReason)
    throw new Error(result.blockedReason);
  return result;
}
