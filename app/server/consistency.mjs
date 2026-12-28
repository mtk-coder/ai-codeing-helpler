import { checkConsistency } from '../services/consistency/check.mjs';

async function loadProjects(c) {
  const { readProjects } = await import(new URL('../storage/projects.mjs', import.meta.url));
  return readProjects(c);
}

export async function handle({ c, method, url, body }, load = loadProjects) {
  if (method !== 'POST' || url.pathname !== '/api/consistency') return;
  const db = await load(c);
  const id = body?.projectId ?? db.activeProjectId;
  const project = db.projects.find((item) => item.id === id);
  if (!project) throw new Error('対象プロジェクトがありません。');
  return checkConsistency(project, body ?? {});
}
