import { decide, overview, pastEvidence } from '../services/tasks/phase-decisions.mjs';
import { updateProjects } from '../storage/projects.mjs';
import { transaction } from '../storage/sqlite.mjs';
import { keepEvidence, keepVersions, readVersion } from '../storage/versions.mjs';

// 画面を開いた後に別のタブで作業案件が変わった場合は、読み書きしない。
function active(db, projectId) {
  const project = db.projects.find((p) => p.id === projectId && p.id === db.activeProjectId);
  if (!project) throw new Error('作業中のプロジェクトが変わりました。再読み込みしてください。');
  return project;
}

// 工程の判定は人が画面で行う。MCP と AI の結果の反映には、この操作を足さない。
export function handle({ c, method, url, body }) {
  if (url.pathname !== '/api/phase-decisions' || !['GET', 'POST'].includes(method)) return;
  if (!c.sqlite) throw new Error('通常起動でのみ工程の判定を使えます。');
  const reader = (sql, project) => (id) => readVersion(sql, project.id, id, 1).body;
  if (method === 'GET')
    return transaction(c, (sql, db) => {
      const project = active(db, url.searchParams.get('projectId'));
      const read = reader(sql, project);
      const id = url.searchParams.get('id');
      return id === null ? overview(db, project, read) : pastEvidence(project, id, read);
    });
  return updateProjects(c, (db, sql) => {
    const project = active(db, body?.projectId);
    const { id } = decide(
      db,
      project,
      body,
      (row) => keepEvidence(sql, project, row),
      (...args) => keepVersions(sql, project, ...args),
    );
    return { recorded: id, ...overview(db, project, reader(sql, project)) };
  });
}
