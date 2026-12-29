import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pickFolder } from '../integrations/folder-picker.mjs';
import { git } from '../integrations/git.mjs';
import { readProjects, updateProjects } from '../storage/projects.mjs';
import { related } from '../core/trace.mjs';
import { safeStoredInstructionForDisplay } from '../core/ai-results.mjs';
import { change, overview, projectById } from '../services/projects/registry.mjs';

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
      if (path === null) return { cancelled: true };
      if (!isAbsolute(path) || !statSync(path).isDirectory()) throw new Error();
      directory = realpathSync(path);
    } catch (cause) {
      throw new Error('フォルダを選択できません。絶対パスを手入力してください。', { cause });
    }
    check();
    let gitRoot = null;
    try {
      gitRoot = realpathSync(git(directory, ['rev-parse', '--show-toplevel']).trimEnd());
    } catch {
      // Git で確認できない既存フォルダも手入力と同様に登録できる。
    }
    check();
    return { directory, gitRoot };
  } finally {
    picking = false;
  }
}

export function handle({ c, method, url, body }, pick = pickFolder) {
  if (method === 'POST' && url.pathname === '/api/projects/pick-folder')
    return choose(c, body, pick);
  if (url.pathname === '/api/projects') {
    if (method === 'GET') return overview(readProjects(c));
    if (method === 'POST') {
      const expected = url.searchParams.get('expectedProjectId');
      return updateProjects(c, (db) => {
        if (expected !== null && expected !== (db.activeProjectId ?? ''))
          throw new Error('作業対象が変わりました。再読み込みしてください。');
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
