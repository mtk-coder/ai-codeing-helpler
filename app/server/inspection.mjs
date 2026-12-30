import { generationResult, registerOnce } from '../services/tasks/materials.mjs';
import { createRequire } from 'node:module';
import { overview, applyInspection } from '../services/inspection/checklists.mjs';

function active(db) {
  const project = db.projects.find((p) => p.id === db.activeProjectId);
  if (!project) throw new Error('プロジェクトを選択してください。');
  return project;
}

// 共通基盤が登録されたときだけ同期 API を解決する。
const require = createRequire(import.meta.url);
export function handle({ c, method, url, body, registrationId }, storage, trace) {
  if (url.pathname !== '/api/inspection') return;
  const { readProjects, updateProjects } = storage ?? require('../storage/projects.mjs');
  if (method === 'GET') {
    const project = active(readProjects(c));
    if (url.searchParams.has('projectId') && url.searchParams.get('projectId') !== project.id)
      throw new Error('プロジェクトが一致しません。');
    return overview(project);
  }
  if (method === 'POST')
    return updateProjects(c, (db) => {
      const project = active(db);
      if (project.id !== body?.projectId)
        throw new Error('プロジェクトが切り替わりました。再読み込みしてください。');
      return registerOnce(project, 'inspection', body, registrationId, () => {
        const result = applyInspection(project, body, trace ?? require('../core/trace.mjs'));
        return ['create', 'update'].includes(body.action)
          ? generationResult(project, result)
          : result;
      });
    });
}
