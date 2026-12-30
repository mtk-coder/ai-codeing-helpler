import { pickFolder } from '../integrations/folder-picker.mjs';
import { gitRoot } from '../integrations/git.mjs';
import { candidate, selectGit, selection } from '../services/projects/git-selection.mjs';
import { randomUUID } from 'node:crypto';
import { destination } from '../storage/sqlite.mjs';
import { moveRegistry, readProjects, updateProjects } from '../storage/projects.mjs';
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

export function handle({ c, method, url, body }, pick = pickFolder) {
  if (url.pathname === '/api/projects/storage') return storage(c, method, body, pick);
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
      return { ...overview(db), ...selection(c, db), selectionRevision: db.selectionRevision };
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
