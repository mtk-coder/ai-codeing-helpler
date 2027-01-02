import { nameLimit, readName, saveName } from '../services/projects/signoffs.mjs';
import { readProjects, updateProjects } from '../storage/projects.mjs';

// 確認や承認の記録に付ける表示名。利用者が入力した値だけを扱い、OS や Git の名前を候補にしない。
export function handle({ c, method, url, body }) {
  if (url.pathname !== '/api/display-name' || !['GET', 'POST'].includes(method)) return;
  if (method === 'GET') return { displayName: readName(readProjects(c)), limit: nameLimit };
  if (Object.keys(body ?? {}).join() !== 'displayName')
    throw new Error('表示名を入力してください。');
  return {
    displayName: updateProjects(c, (db) => saveName(db, body.displayName)),
    limit: nameLimit,
  };
}
