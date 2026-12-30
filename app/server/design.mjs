import { generateSpec, registerOnce } from '../services/tasks/materials.mjs';
import { createRequire } from 'node:module';
import { createPlan, editDocument } from '../services/design/catalog.mjs';

const require = createRequire(import.meta.url);
function select(db, projectId) {
  const project = db.projects.find((p) => p.id === projectId);
  if (!project) throw new Error('プロジェクトが見つかりません。');
  return project;
}

export function handle({ c, method, url, body, registrationId }, dependencies = {}) {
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
    // 画面を開いてから保存ロック取得までに別タブが作業対象を切り替えた場合は書き込まない。
    const expected = url.searchParams.getAll('expectedProjectId');
    if (
      expected.length &&
      (expected.length !== 1 ||
        !expected[0] ||
        expected[0] !== body?.projectId ||
        expected[0] !== db.activeProjectId)
    )
      throw new Error('作業中のプロジェクトが変わりました。再読み込みしてください。');
    const project = select(db, body?.projectId);
    if (body.action === 'plan') return createPlan(project, body, trace);
    function save() {
      const previous = project.documents?.find((row) => row.id === body.id);
      const doc = editDocument(project, body, trace);
      return doc.type === 'SPEC' ? generateSpec(project, doc, previous, trace) : doc;
    }
    return body.type === 'SPEC'
      ? registerOnce(project, 'spec', body, registrationId, save)
      : save();
  });
}
