import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { createId, searchView } from '../../core/trace.mjs';

export function projectById(db, id) {
  const project = db.projects.find((p) => p.id === id);
  if (!project) throw new Error('プロジェクトが見つかりません。');
  return project;
}

export function overview(db) {
  const { activeProjectId } = db;
  // 機能別の保存領域は各 API で扱う。
  const projects = db.projects.map((project) => {
    const { id, name, directory, language, framework, defaults } = project;
    return {
      id,
      name,
      directory,
      language,
      framework,
      defaults,
      records:
        id === activeProjectId
          ? searchView(project).records.map(({ id, title, status, specIds }) => ({
              id,
              title,
              status,
              specIds,
            }))
          : [],
    };
  });
  return { activeProjectId, projects };
}

function field(value) {
  if (typeof value !== 'string') throw new Error('文字列を入力してください。');
  return value.trim();
}

// テキスト欄で消える改行や、Windows が別名に解決する末尾の半角空白・ピリオドは拒否する。
export function projectDirectory(path) {
  if (
    typeof path !== 'string' ||
    !path.isWellFormed() ||
    /[\r\n\0]/.test(path) ||
    !isAbsolute(path) ||
    (process.platform === 'win32' &&
      path.split(/[\\/]/).some((part) => part !== '.' && part !== '..' && /[ .]$/.test(part))) ||
    !statSync(path, { throwIfNoEntry: false })?.isDirectory()
  )
    throw new Error('既存ディレクトリの絶対パスを確認してください。');
  return realpathSync(path);
}

export function change(db, input) {
  const { action, id } = input;
  if (action === 'create' || action === 'update') {
    const p =
      action === 'create'
        ? {
            id: createId('PROJECT'),
            language: '',
            framework: '',
            defaults: {},
            records: [],
            links: [],
          }
        : projectById(db, id);
    const name = field(input.name === undefined ? p.name : input.name);
    if (!name) throw new Error('名前を入力してください。');
    const directory = projectDirectory(input.directory === undefined ? p.directory : input.directory);
    if (db.projects.some((other) => other !== p && !relative(other.directory, directory)))
      throw new Error('登録済みのディレクトリです。');
    const defaults = input.defaults === undefined ? p.defaults : input.defaults;
    if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults))
      throw new Error('初期設定はオブジェクトで指定してください。');
    if (Object.hasOwn(defaults, 'draftCheck') && typeof defaults.draftCheck !== 'boolean')
      throw new Error('下書きのAIチェックには true または false を指定してください。');
    const language = field(input.language === undefined ? p.language : input.language);
    const framework = field(input.framework === undefined ? p.framework : input.framework);
    Object.assign(p, { name, directory, language, framework, defaults });
    if (action === 'create') {
      db.projects.push(p);
      db.activeProjectId = p.id;
    }
  } else if (action === 'switch') {
    db.activeProjectId = projectById(db, id).id;
  } else if (action === 'remove') {
    projectById(db, id);
    db.projects = db.projects.filter((p) => p.id !== id);
    if (db.activeProjectId === id) db.activeProjectId = null;
  } else throw new Error('操作が不正です。');
  return overview(db);
}
