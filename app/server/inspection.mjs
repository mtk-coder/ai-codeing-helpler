import { generationResult, registerOnce } from '../services/tasks/materials.mjs';
import { createRequire } from 'node:module';
import { checkSignoffs, index, readName, runSignoffs } from '../services/projects/signoffs.mjs';
import { applyInspection, lateFailures, overview } from '../services/inspection/checklists.mjs';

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
    const db = readProjects(c);
    const project = active(db);
    if (url.searchParams.has('projectId') && url.searchParams.get('projectId') !== project.id)
      throw new Error('プロジェクトが一致しません。');
    const data = overview(project);
    const find = index(project);
    return {
      ...data,
      inspections: data.inspections.map((run) => ({ ...run, signoffs: runSignoffs(find, run) })),
      signer: readName(db),
    };
  }
  if (method === 'POST')
    return updateProjects(c, (db) => {
      const project = active(db);
      if (project.id !== body?.projectId)
        throw new Error('プロジェクトが切り替わりました。再読み込みしてください。');
      return registerOnce(project, 'inspection', body, registrationId, () => {
        const result = applyInspection(project, body, trace ?? require('../core/trace.mjs'));
        // 確認の開始と判定だけを記録する。返す写しに付け、保存する確認記録には足さない。
        if (body.action === 'select') checkSignoffs.start(db, project, result);
        if (body.action === 'record') {
          checkSignoffs.record(db, project, result, body.itemId);
          return {
            ...result,
            signoffs: runSignoffs(index(project), result),
            lateFailures: lateFailures(project),
          };
        }
        return ['create', 'update'].includes(body.action)
          ? generationResult(project, result)
          : result;
      });
    });
}
