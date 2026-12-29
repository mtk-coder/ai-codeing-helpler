import { readProjects, updateProjects } from '../storage/projects.mjs';
import { related } from '../core/trace.mjs';
import { change, overview, projectById } from '../services/projects/registry.mjs';

export function handle({ c, method, url, body }) {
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
    return related(projectById(readProjects(c), params.get('projectId')), params.get('id'));
  }
}
