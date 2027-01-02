import {
  editNonfunctional,
  readNonfunctional,
  textLimit,
} from '../services/design/nonfunctional.mjs';
import { readProjects, updateProjects } from '../storage/projects.mjs';

// 画面を開いた後に別のタブで作業案件が変わった場合は、読み書きしない。
function active(db, projectId) {
  const project = db.projects.find((p) => p.id === projectId && p.id === db.activeProjectId);
  if (!project) throw new Error('作業中のプロジェクトが変わりました。再読み込みしてください。');
  return project;
}

export function handle({ c, method, url, body }) {
  if (url.pathname !== '/api/nonfunctional') return;
  const view = (project, data) => ({ projectId: project.id, textLimit, ...data });
  if (method === 'GET') {
    const project = active(readProjects(c), url.searchParams.get('projectId'));
    return view(project, readNonfunctional(project));
  }
  if (method !== 'POST') return;
  return updateProjects(c, (db) => {
    const project = active(db, body?.projectId);
    return view(project, editNonfunctional(project, body));
  });
}
