import { ownerKeys, protectOriginals } from './attachments.mjs';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parseJSON } from '../core/json.mjs';
import { locked, save } from './state.mjs';

function validate(c, db) {
  if (
    db?.version !== 1 ||
    db.root !== c.root ||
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
  return locked(c, () => {
    const db = readProjects(c);
    const updateRevision = trackSelection(db, initializingGit);
    const before = violations(db);
    const owners = new Map(db.projects.map((p) => [p.id, ownerKeys(p)]));
    const result = fn(db);
    if (typeof result?.then === 'function')
      throw new Error('更新処理は同期関数で指定してください。');
    updateRevision();
    validate(c, db);
    // 旧版の問題は維持したまま、別の主体・対象への付替えや重複の増加を拒否する。
    for (const [key, count] of violations(db)) {
      if (count > (before.get(key) ?? 0))
        throw new Error('同じプロジェクトの仕様IDを指定してください。');
    }
    protectOriginals(c, db, owners);
    save({ ...c, file: join(c.dir, 'projects.json') }, db);
    return result;
  });
}
