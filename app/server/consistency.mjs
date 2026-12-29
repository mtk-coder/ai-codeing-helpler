import { checkConsistency } from '../services/consistency/check.mjs';

async function loadProjects(c) {
  const { readProjects } = await import(new URL('../storage/projects.mjs', import.meta.url));
  return readProjects(c);
}

export async function handle({ c, method, url, body }, load = loadProjects) {
  if (method !== 'POST' || url.pathname !== '/api/consistency') return;
  const db = await load(c);
  const id = body?.projectId ?? db.activeProjectId;
  // 明示した資料の読取は従来どおり許可し、画面の照合だけは同じ登録簿で選択も確認する。
  const expected = body?.expectedProjectId;
  if (
    expected !== undefined &&
    (typeof expected !== 'string' || expected !== db.activeProjectId || expected !== id)
  )
    throw new Error('作業対象が変わりました。対象を再確認してください。');
  const project = db.projects.find((item) => item.id === id);
  if (!project) throw new Error('対象プロジェクトがありません。');
  return checkConsistency(project, body ?? {});
}
