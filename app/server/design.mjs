import { createRequire } from 'node:module';
import { createPlan, editDocument } from '../services/design/catalog.mjs';

const require = createRequire(import.meta.url);
const MAX_UPDATE_BYTES = 4224;

// 更新時に必要なIDと編集可能な項目を含め、共通登録簿の保存前に確認する。
function checkUpdateSize(projectId, { id, title, content, sourceIds }) {
  const update = { projectId, action: 'update', id, title, content, sourceIds };
  if (Buffer.byteLength(JSON.stringify(update)) > MAX_UPDATE_BYTES)
    throw new Error('資料の更新用JSONが4224バイトを超えます。');
}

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
    const result = editDocument(project, body, trace);
    if (body.action === 'create') checkUpdateSize(project.id, result);
    return result;
  });
}
