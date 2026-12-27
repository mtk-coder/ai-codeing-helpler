import { createRequire } from 'node:module';
import { createPlan, editDocument } from '../services/design/catalog.mjs';

const require = createRequire(import.meta.url);

function select(db, projectId) {
  const project = db.projects.find((p) => p.id === projectId);
  if (!project) throw new Error('プロジェクトが見つかりません。');
  return project;
}

export function handle({ c, method, url, body }, dependencies = {}) {
  if (url.pathname !== '/api/design' || !['GET', 'POST'].includes(method)) return;
  const storage = dependencies.storage ?? require('../storage/projects.mjs');
  if (method === 'GET') {
    const project = select(storage.readProjects(c), url.searchParams.get('projectId'));
    const { documents = [], plans = [] } = project;
    const id = url.searchParams.get('id');
    if (id === null) return { documents, plans };
    const item = [...documents, ...plans].find((entry) => entry.id === id);
    if (!item) throw new Error('資料または計画が見つかりません。');
    return item;
  }
  const trace = dependencies.trace ?? require('../core/trace.mjs');
  return storage.updateProjects(c, (db) => {
    const project = select(db, body?.projectId);
    return body.action === 'plan'
      ? createPlan(project, body, trace)
      : editDocument(project, body, trace);
  });
}
