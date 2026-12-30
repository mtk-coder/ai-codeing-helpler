import { lstatSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { context, git, gitRoot } from '../../integrations/git.mjs';
import { change, projectById, projectDirectory } from './registry.mjs';

const stale = '作業対象が変わりました。再読み込みしてください。';

function activeDirectory(c, db) {
  if (db.activeProjectId === null) return c?.root ?? null;
  const directory = projectById(db, db.activeProjectId).directory;
  return c?.sqlite && c.root && directory !== c.root ? null : directory;
}

// 通常登録したサブフォルダから暗黙に操作範囲を親へ広げない。
export function selection(c, db) {
  const { activeProjectId } = db;
  const directory = activeDirectory(c, db);
  let root = null;
  if (directory) {
    try {
      if (projectDirectory(directory) === directory && gitRoot(directory) === directory)
        root = directory;
    } catch {
      // 未管理、移動済み、アクセス不能でも登録簿は利用できる。
    }
  }
  return { activeProjectId, gitRoot: root };
}

// 書き込み時は必ず登録簿をロックして読み直した db を渡す。
export function selectedContext(c, db, expectedProjectId, expectedGitRoot) {
  if (
    db.activeProjectId !== expectedProjectId ||
    !expectedGitRoot ||
    activeDirectory(c, db) !== expectedGitRoot ||
    projectDirectory(expectedGitRoot) !== expectedGitRoot
  )
    throw new Error(stale);
  const repo = context(expectedGitRoot);
  if (repo.root !== expectedGitRoot) throw new Error(stale);
  return repo;
}

function detect(directory) {
  try {
    return projectDirectory(gitRoot(directory));
  } catch (error) {
    // Git 不在、権限エラー、bare、壊れた管理領域を非 Git と誤認しない。
    if (
      !/fatal: not a git repository \(or any of the parent directories\): \.git/.test(error.message)
    )
      throw new Error('Git の管理状態を確認できません。', { cause: error });
    for (let path = directory; ; path = dirname(path)) {
      if (
        lstatSync(join(path, '.git'), { throwIfNoEntry: false }) ||
        basename(path).toLowerCase() === '.git'
      )
        throw new Error('既存の Git 管理領域を確認してください。', { cause: error });
      if (path === dirname(path)) return null;
    }
  }
}

export function candidate(db, input) {
  if (input?.expectedProjectId !== (db.activeProjectId ?? '')) throw new Error(stale);
  const directory = projectDirectory(input.directory);
  const root = detect(directory);
  const target = root ?? directory;
  const existing = db.projects.find((p) => p.directory && !relative(p.directory, target));
  if (existing && existing.directory !== target) throw new Error(stale);
  const { dev, ino, birthtimeNs } = statSync(target, { bigint: true });
  return {
    directory,
    gitRoot: root,
    projectId: existing?.id ?? null,
    selectionRevision: db.selectionRevision ?? 0,
    activeDirectory: db.projects.find((p) => p.id === db.activeProjectId)?.directory ?? null,
    name: existing?.name ?? (basename(target).trim() || target),
    identity: [dev, ino, birthtimeNs].join('-'),
  };
}

export function selectGit(db, input) {
  const target = candidate(db, input);
  if (Object.entries(target).some(([key, value]) => input[key] !== value)) throw new Error(stale);
  const directory = target.gitRoot ?? target.directory;
  if (target.gitRoot === null) {
    if (input.confirmInit !== true) throw new Error('Git の初期化を確認してください。');
    git(directory, ['init', '--quiet']);
    if (gitRoot(directory) !== directory) throw new Error(stale);
  } else if (input.confirmInit !== false) throw new Error(stale);
  return change(
    db,
    target.projectId
      ? { action: 'switch', id: target.projectId }
      : { action: 'create', directory, name: target.name },
  );
}
