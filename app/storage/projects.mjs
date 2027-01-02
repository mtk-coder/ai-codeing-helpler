import { ownerKeys, protectOriginals } from './attachments.mjs';
import { createBackup } from './backup.mjs';
import { transaction, put, originals, registry, relocate } from './sqlite.mjs';
import { isAbsolute, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parseJSON } from '../core/json.mjs';
import { record, snapshot } from './versions.mjs';
import { locked, save } from './state.mjs';

function validate(c, db) {
  if (
    db?.version !== 1 ||
    db.root !== (c.sqlite ? null : c.root) ||
    !Number.isSafeInteger(db.selectionRevision) ||
    db.selectionRevision < 0 ||
    !Array.isArray(db.projects) ||
    !db.projects.every(
      (p) =>
        typeof p?.id === 'string' &&
        Number.isSafeInteger(p.draftCheckRevision ?? 0) &&
        Array.isArray(p.records) &&
        Array.isArray(p.links),
    ) ||
    new Set(db.projects.map((p) => p.id)).size !== db.projects.length ||
    (db.activeProjectId !== null && !db.projects.some((p) => p.id === db.activeProjectId))
  )
    throw new Error('この作業ツリーのプロジェクト登録簿が不正です。');
  return db;
}

export function readProjects(c) {
  if (c.sqlite) return transaction(c, (_, db) => validate(c, db));
  let raw;
  try {
    raw = readFileSync(join(c.dir, 'projects.json'), 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return { version: 1, root: c.root, activeProjectId: null, selectionRevision: 0, projects: [] };
  }
  const db = parseJSON(raw);
  if (db?.version === 1 && db.selectionRevision === undefined) db.selectionRevision = 0;
  return validate(c, db);
}

// 資料の過去の版も合わせて読む。Git ごとの旧登録簿には版がないため、sql を渡さない。
export const readWithVersions = (c, fn) =>
  c.sqlite ? transaction(c, (sql, db) => fn(validate(c, db), sql)) : fn(readProjects(c));

// 選択先の変更だけを数える。更新処理から渡された世代は保存しない。
function trackSelection(db, initializingGit) {
  const { activeProjectId, selectionRevision } = db;
  const directory = () => db.projects.find((p) => p.id === db.activeProjectId)?.directory;
  const before = directory();
  const checks = new Map(db.projects.map((p) => [p.id, p.defaults?.draftCheck === true]));
  // 同じ登録先の Git 初期化も操作先の変更。副作用の前に上限を確認する。
  if (initializingGit && selectionRevision === Number.MAX_SAFE_INTEGER)
    throw new Error('作業対象の変更回数が上限に達しました。');
  return () => {
    // 同じ案件でオフ→オンに戻しても、以前の送信確認は無効にする。
    for (const project of db.projects) {
      if ((checks.get(project.id) ?? false) !== (project.defaults?.draftCheck === true))
        project.draftCheckRevision = (project.draftCheckRevision ?? 0) + 1;
    }
    const changed =
      initializingGit || db.activeProjectId !== activeProjectId || directory() !== before;
    db.selectionRevision = changed ? selectionRevision + 1 : selectionRevision;
  };
}

// 共通索引と、機能側で再保存の元になる同名の参照を別々に数える。
export function* invalidReferences(project) {
  const ids = new Set(project.records.map((r) => r.id));
  const collections = {
    records: project.records,
    tasks: project.tasks,
    plans: project.plans,
    documents: project.documents,
    inspections: project.inspections,
    testCases: project.testCases,
    'aiRules.instructions': project.aiRules?.instructions,
    'security.results': project.security?.results,
  };
  for (const [collection, rows] of Object.entries(collections)) {
    for (const row of rows ?? []) {
      if (row.specIds === undefined) continue;
      if (!Array.isArray(row.specIds)) throw new Error('仕様IDの配列が不正です。');
      for (const specId of row.specIds) {
        if (typeof specId !== 'string' || !specId.startsWith('SPEC-') || !ids.has(specId))
          yield { collection, id: row.id, specId };
      }
    }
  }
}

function violations(db) {
  const counts = new Map();
  for (const project of db.projects) {
    for (const issue of invalidReferences(project)) {
      const key = JSON.stringify([project.id, issue]);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

export function updateProjects(c, fn, { initializingGit = false } = {}) {
  function run(db, sql) {
    validate(c, db);
    const updateRevision = trackSelection(db, initializingGit);
    const before = violations(db);
    const owners = new Map(db.projects.map((p) => [p.id, ownerKeys(p)]));
    const contents = sql && snapshot(db);
    // sql は、登録簿と同じトランザクションで別の表へも書く処理だけが使う。
    const result = fn(db, sql);
    if (typeof result?.then === 'function')
      throw new Error('更新処理は同期関数で指定してください。');
    updateRevision();
    validate(c, db);
    // 旧版の問題は維持したまま、別の主体・対象への付替えや重複の増加を拒否する。
    for (const [key, count] of violations(db)) {
      if (count > (before.get(key) ?? 0))
        throw new Error('同じプロジェクトの仕様IDを指定してください。');
    }
    protectOriginals(c, db, owners, sql ? (id) => originals(sql, id) : undefined);
    if (sql) {
      checkRegistry(db);
      // 資料と版は同じトランザクションで確定し、片方だけを残さない。
      record(sql, contents, db);
      put(sql, c.storeId, db);
    } else save({ ...c, file: join(c.dir, 'projects.json') }, db);
    return result;
  }
  return locked(c, () =>
    c.sqlite ? transaction(c, (sql, db) => run(db, sql), true) : run(readProjects(c)),
  );
}

function checkRegistry(db) {
  validate({ root: null }, db);
  for (const p of db.projects) {
    const ids = new Set(p.records.map((r) => r.id));
    const tasks = new Set((p.tasks ?? []).map((t) => t.id));
    const taskPlans = new Map((p.tasks ?? []).map((t) => [t.id, t.planId]));
    const docs = new Set((p.documents ?? []).map((d) => d.id));
    const indexed = new Map(p.records.map((r) => [r.id, r]));
    const linked = (row) =>
      ids.has(row.id) &&
      JSON.stringify(row.specIds ?? []) === JSON.stringify(indexed.get(row.id).specIds ?? []);
    const brokenPlan = (plan) => {
      const steps = new Set();
      for (const step of plan.steps ?? []) {
        if (
          !ids.has(step.id) ||
          steps.has(step.id) ||
          (step.dependsOn ?? []).some((id) => !steps.has(id))
        )
          return true;
        steps.add(step.id);
      }
      return false;
    };
    if (
      !p.id ||
      !isAbsolute(p.directory) ||
      ids.size !== p.records.length ||
      p.records.some((r) => !r.id || typeof r.id !== 'string') ||
      invalidReferences(p).next().value ||
      tasks.size !== (p.tasks ?? []).length ||
      docs.size !== (p.documents ?? []).length ||
      [...(p.documents ?? []), ...(p.plans ?? [])].some(
        (row) => !linked(row) || (row.sourceIds ?? []).some((id) => !docs.has(id)),
      ) ||
      (p.plans ?? []).some(brokenPlan) ||
      p.records.some((row) => row.id.startsWith('TASK-') && !tasks.has(row.id)) ||
      (p.testCases ?? []).some(
        (row) =>
          !linked(row) ||
          !ids.has(row.changeId) ||
          !ids.has(row.designId) ||
          (row.runs ?? []).some((run) => !ids.has(run.id) || indexed.get(run.id).caseId !== row.id),
      ) ||
      (p.aiResults ?? []).some(
        (row) =>
          row.projectId !== p.id ||
          !p.aiRules?.instructions?.some(
            (ins) => ins.id === row.instructionId && ins.taskId === row.taskId,
          ),
      ) ||
      p.links.some((l) => !ids.has(l.fromId) || !ids.has(l.toId)) ||
      (p.tasks ?? []).some(
        (t) =>
          !linked(t) ||
          !p.plans?.some(
            (plan) =>
              plan.id === t.planId &&
              ids.has(plan.id) &&
              (!t.stepId || plan.steps?.some((step) => step.id === t.stepId)),
          ) ||
          !p.links.some(
            (l) => l.fromId === t.planId && l.toId === t.id && l.relation === 'hasTask',
          ) ||
          (t.dependsOn ?? []).some((id) => id === t.id || taskPlans.get(id) !== t.planId),
      )
    )
      throw new Error('登録簿の参照を確認してください。');
  }
}
export const openRegistry = (repo, home) => registry(repo, checkRegistry, home);
export const moveRegistry = (c, path) => relocate(c, path, checkRegistry);
export const backupRegistry = (c, folder, options) =>
  createBackup(c, folder, checkRegistry, options);
