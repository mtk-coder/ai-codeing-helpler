import { pickFolder } from '../integrations/folder-picker.mjs';
import { findSecrets, restoreGuide, restoreSteps } from '../services/projects/backup.mjs';
import { inspectFolder, readSource } from '../storage/backup.mjs';
import { git, gitRoot } from '../integrations/git.mjs';
import { candidate, selectGit, selection } from '../services/projects/git-selection.mjs';
import { randomUUID } from 'node:crypto';
import { destination, original, originals } from '../storage/sqlite.mjs';
import { brokenVersions, mendVersion, versionBatch } from '../storage/versions.mjs';
import { backupRegistry, moveRegistry, readProjects, updateProjects } from '../storage/projects.mjs';
import { digest } from '../core/patch.mjs';
import { related } from '../core/trace.mjs';
import { safeStoredInstructionForDisplay } from '../core/ai-results.mjs';
import { change, overview, projectById, projectDirectory } from '../services/projects/registry.mjs';

let picking = false;

async function choose(c, body, pick) {
  if (typeof body?.expectedProjectId !== 'string' || Object.keys(body).length !== 1)
    throw new Error('作業対象を指定してください。');
  const check = () => {
    if ((readProjects(c).activeProjectId ?? '') !== body.expectedProjectId)
      throw new Error('作業対象が変わりました。再読み込みしてください。');
  };
  check();
  if (picking) throw new Error('別のフォルダ選択が進行中です。');
  picking = true;
  try {
    let directory;
    try {
      const path = await pick();
      if (path !== null) directory = projectDirectory(path);
    } catch (cause) {
      throw new Error('フォルダを選択できません。絶対パスを手入力してください。', { cause });
    }
    check();
    if (directory === undefined) return { cancelled: true };
    let root = null;
    try {
      root = gitRoot(directory);
    } catch {
      // Git で確認できない既存フォルダも手入力と同様に登録できる。
    }
    check();
    return { directory, gitRoot: root };
  } finally {
    picking = false;
  }
}

const pending = new WeakMap();
async function storage(c, method, body, pick) {
  if (!c.sqlite) throw new Error('通常起動でのみ変更できます。');
  readProjects(c);
  if (method === 'GET') return { path: c.sqlite };
  const choice = pending.get(c);
  pending.delete(c);
  if (body?.action === 'cancel') return { cancelled: true };
  if (body?.action === 'preview') {
    const folder = body.folder || (await pick());
    if (folder === null) return { cancelled: true };
    const next = { path: destination(folder), confirmation: randomUUID() };
    pending.set(c, next);
    return next;
  }
  if (
    body?.action === 'move' &&
    choice &&
    body.confirmation === choice.confirmation &&
    body.path === choice.path &&
    body.current === c.sqlite
  )
    return moveRegistry(c, choice.path);
  throw new Error('保存先を再確認してください。');
}

const backups = new WeakMap();
const listAttachments = (sql, db) =>
  db.projects.flatMap((p) =>
    originals(sql, p.id).map((item) => ({ item, project: p.name, name: item.name })),
  );
function* pastVersions(read) {
  for (let after = 0; ;) {
    const rows = read((sql) => versionBatch(sql, after));
    if (!rows.length) return;
    yield* rows;
    after = rows.at(-1).position;
  }
}
// 作成前の確認では控えを作らず、置き場所、大きさ、認証情報らしい値の有無を示す。
function previewBackup(c, folder) {
  const target = inspectFolder(c, folder);
  const { db, items } = readSource(c, (sql, data) => ({
    db: data,
    items: listAttachments(sql, data),
  }));
  let inGit = true;
  try {
    // .git の中は作業ツリーではないため、管理情報の場所を求めて判定する。
    git(target.folder, ['rev-parse', '--git-dir']);
  } catch {
    inGit = false;
  }
  // 調べる間に他の保存を待たせないよう、添付は1件ずつ読む。
  const secrets = findSecrets(
    db,
    items.map((row) => ({ ...row, read: () => readSource(c, (sql) => original(sql, row.item)) })),
    { versions: pastVersions((fn) => readSource(c, fn)) },
  );
  const choice = { folder: target.folder, confirmation: randomUUID() };
  backups.set(c, choice);
  return {
    ...target,
    ...choice,
    inGit,
    projects: db.projects.length,
    attachments: items.length,
    secrets,
  };
}
async function backup(c, method, body, pick) {
  if (!c.sqlite) throw new Error('通常起動でのみ控えを作れます。');
  if (method === 'GET') return { data: c.dir, steps: restoreSteps };
  // 壊れた過去の版があると控えを作れない。一覧から1件ずつ、利用者が確かめて直すか消す。
  if (body?.action === 'broken') return { rows: readSource(c, brokenVersions) };
  if (body?.action === 'mend') {
    if (body.approved !== true) throw new Error('直す版を確認してください。');
    return updateProjects(c, (db, sql) => ({
      plan: mendVersion(sql, db, body),
      rows: brokenVersions(sql, db),
    }));
  }
  const choice = backups.get(c);
  backups.delete(c);
  if (body?.action === 'cancel') return { cancelled: true };
  if (body?.action === 'preview') {
    let folder = body.folder;
    if (!folder) {
      if (picking) throw new Error('別のフォルダ選択が進行中です。');
      picking = true;
      try {
        folder = await pick('backup');
      } catch (cause) {
        throw new Error('フォルダを選択できません。絶対パスを手入力してください。', { cause });
      } finally {
        picking = false;
      }
    }
    return folder === null ? { cancelled: true } : previewBackup(c, folder);
  }
  if (
    body?.action === 'create' &&
    choice &&
    body.confirmation === choice.confirmation &&
    body.folder === choice.folder
  ) {
    const { inspected, ...result } = backupRegistry(c, choice.folder, {
      guide: restoreGuide,
      inspect: (db, sql) =>
        findSecrets(
          db,
          listAttachments(sql, db).map((row) => ({ ...row, read: () => original(sql, row.item) })),
          { versions: pastVersions((fn) => fn(sql)) },
        ),
    });
    return { ...result, secrets: inspected };
  }
  throw new Error('控えを置くフォルダを確認し直してください。');
}

export function handle({ c, method, url, body }, pick = pickFolder) {
  if (url.pathname === '/api/projects/storage') return storage(c, method, body, pick);
  if (url.pathname === '/api/projects/backup') return backup(c, method, body, pick);
  if (method === 'POST' && url.pathname === '/api/projects/git-preview')
    return candidate(readProjects(c), body);
  if (method === 'POST' && url.pathname === '/api/projects/git-select')
    return updateProjects(
      c,
      (db) => {
        if (c.sqlite && c.root && body?.gitRoot !== c.root)
          throw new Error('起動時の Git 対象と異なります。');
        return selectGit(db, body);
      },
      {
        initializingGit: body?.confirmInit === true,
      },
    );
  if (method === 'POST' && url.pathname === '/api/projects/pick-folder')
    return choose(c, body, pick);
  if (url.pathname === '/api/projects') {
    if (method === 'GET') {
      const db = readProjects(c);
      return { ...overview(db), ...selection(c, db) };
    }
    if (method === 'POST') {
      const expected = url.searchParams.get('expectedProjectId');
      return updateProjects(c, (db) => {
        if (expected !== null && expected !== (db.activeProjectId ?? ''))
          throw new Error('作業対象が変わりました。再読み込みしてください。');
        const hashes = url.searchParams.getAll('expectedDefaultsHash');
        if (hashes.length) {
          if (hashes.length !== 1 || !/^[a-f0-9]{64}$/.test(hashes[0]) || body?.action !== 'update')
            throw new Error('初期設定の照合値が不正です。');
          const current = projectById(db, body.id).defaults ?? {};
          if (digest(JSON.stringify(current)) !== hashes[0])
            throw new Error('初期設定が変更されました。下書きを確認してください。');
        }
        return change(db, body);
      });
    }
  }
  if (method === 'GET' && url.pathname === '/api/related') {
    const params = url.searchParams;
    const result = related(projectById(readProjects(c), params.get('projectId')), params.get('id'));
    result.records = result.records.map((record) => {
      if (!record.id.startsWith('CHANGE-') || !record.instruction) return record;
      const { instruction, ...rest } = record;
      const safe = safeStoredInstructionForDisplay(instruction);
      return safe ? { ...rest, instruction: safe } : rest;
    });
    return result;
  }
}
