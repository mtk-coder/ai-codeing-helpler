import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parseJSON } from '../core/json.mjs';
import { locked, save } from './state.mjs';

function validate(c, db) {
  if (
    db?.version !== 1 ||
    db.root !== c.root ||
    !Array.isArray(db.projects) ||
    !db.projects.every(
      (p) => typeof p?.id === 'string' && Array.isArray(p.records) && Array.isArray(p.links),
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
    return { version: 1, root: c.root, activeProjectId: null, projects: [] };
  }
  return validate(c, parseJSON(raw));
}

export function updateProjects(c, fn) {
  return locked(c, () => {
    const db = readProjects(c);
    const result = fn(db);
    if (typeof result?.then === 'function')
      throw new Error('更新処理は同期関数で指定してください。');
    save({ ...c, file: join(c.dir, 'projects.json') }, validate(c, db));
    return result;
  });
}
