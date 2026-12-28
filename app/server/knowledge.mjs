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
  const testing =
    typeof body?.sourceId === 'string' && body.sourceId.trim().startsWith('TEST-')
      ? (dependencies?.testing ?? (await import(new URL('./testing.mjs', import.meta.url))).handle)
      : undefined;
  return storage.updateProjects(c, (db) => {
    const project = active(db, body?.projectId);
    // 保存中の同じスナップショットでテスト API の現行判定を使う。再読込はしない。
    const currentCases = () => {
      const target = new URL('/api/testing', url);
      target.searchParams.set('projectId', project.id);
      return testing({ c, method: 'GET', url: target }, { readProjects: () => db }).cases;
    };
    return register(project, body, trace, currentCases);
  });
}
