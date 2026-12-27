import { register, search } from '../services/knowledge/cases.mjs';

function active(db, id) {
  const project = db.projects.find((p) => p.id === db.activeProjectId);
  if (!project || id !== project.id) throw new Error('対象プロジェクトを選び直してください。');
  return project;
}

export async function handle({ c, method, url, body }, dependencies) {
  if (url.pathname !== '/api/knowledge' || !['GET', 'POST'].includes(method)) return;
  const storage =
    dependencies ?? (await import(new URL('../storage/projects.mjs', import.meta.url)));
  if (method === 'GET') {
    const db = storage.readProjects(c);
    const project = active(db, url.searchParams.get('projectId') ?? db.activeProjectId);
    return {
      projectId: project.id,
      name: project.name,
      entries: search(project, url.searchParams.get('q') ?? ''),
    };
  }
  const trace = dependencies ?? (await import(new URL('../core/trace.mjs', import.meta.url)));
  return storage.updateProjects(c, (db) => register(active(db, body?.projectId), body, trace));
}
