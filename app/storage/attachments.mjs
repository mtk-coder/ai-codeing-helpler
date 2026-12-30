import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
export const max = 16 * 1024 * 1024;
export function requireValid(value, message = '添付情報が不正です。') {
  if (!value) throw new Error(message);
}
export function directory(path) {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  requireValid(lstatSync(path).isDirectory(), '添付保存先を確認してください。');
  return path;
}
export function regular(path, limit) {
  const stat = lstatSync(path);
  requireValid(stat.isFile() && stat.nlink === 1 && stat.size <= limit);
  return stat;
}
export function validName(name) {
  return (
    name && name.length <= 200 && !/[\p{Cc}<>:"/\\|?*]/u.test(name) && /\.(md|xlsx)$/i.test(name)
  );
}

export function attachmentIndex(c, projectId) {
  const root = directory(join(c.dir, 'attachments'));
  const dir = directory(
    join(root, createHash('sha256').update(JSON.stringify(projectId)).digest('hex')),
  );
  const files = readdirSync(dir).filter((n) => /^[0-9a-f-]{36}\.json$/.test(n));
  const items = files.map((file) => {
    const path = join(dir, file);
    regular(path, 8192);
    const item = JSON.parse(readFileSync(path, 'utf8'));
    requireValid(
      item.id + '.json' === file &&
        item.projectId === projectId &&
        validName(item.name) &&
        Number.isInteger(item.size) &&
        item.size > 0 &&
        item.size <= max,
    );
    return item;
  });

  return { dir, items };
}

export function ownerKeys(project) {
  const keys = new Set();
  for (const item of project.documents ?? []) if (item.type === 'SPEC') keys.add('spec:' + item.id);
  for (const item of project.checklists ?? []) keys.add('inspection:' + item.id);
  for (const item of project.aiRules?.rules ?? []) keys.add('rule:' + item.id);
  return keys;
}

// 更新前に存在した対象だけ保護し、旧版で孤立した原本が他の保存を妨げないようにする。
export function protectOriginals(c, db, before, list = id => attachmentIndex(c,id).items) {
  const projects = new Map(db.projects.map((project) => [project.id, project]));
  for (const [projectId, previous] of before) {
    const project = projects.get(projectId);
    const current = project ? ownerKeys(project) : new Set();
    if (project && [...previous].every((key) => current.has(key))) continue;
    const items = list(projectId);
    if (!project && items.length)
      throw new Error(
        '添付原本があるため案件を解除できません。案件を選択し、各添付欄と設計画面の「削除済みの対象に残る原本を管理」で必要な原本を取得してから原本を削除してください。',
      );
    for (const item of items) {
      const key = item.kind + ':' + item.ownerId;
      if (item.ownerId && previous.has(key) && !current.has(key))
        throw new Error(
          '添付原本があるため削除できません。必要な原本を取得し、添付欄で原本をすべて削除してから再度お試しください。',
        );
    }
  }
}
