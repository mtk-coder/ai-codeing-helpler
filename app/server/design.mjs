import { randomUUID } from 'node:crypto';
import { digest } from '../core/patch.mjs';
import { generateSpec, registerOnce } from '../services/tasks/materials.mjs';
import { createRequire } from 'node:module';
import { createPlan, editDocument } from '../services/design/catalog.mjs';

const require = createRequire(import.meta.url);
function select(db, projectId) {
  const project = db.projects.find((p) => p.id === projectId);
  if (!project) throw new Error('プロジェクトが見つかりません。');
  return project;
}

// 正本やタスクの入力に混ぜず、直前の一括反映だけを保存する。
function remember(project, doc, body) {
  const id = doc.id;
  if (project.draftUndos) delete project.draftUndos[id];
  const changes = body.draftUndo;
  if (!changes || !['SPEC', 'DESIGN'].includes(doc.type)) return;
  const content = doc.content.replace(/\r\n?/g, '\n');
  if (
    !Array.isArray(changes) ||
    !changes.length ||
    changes.length > 20 ||
    changes.some(
      (change) =>
        !Number.isSafeInteger(change?.start) ||
        change.start < 0 ||
        ![change.before, change.after].every(
          (value) => typeof value === 'string' && value.trim() && value.isWellFormed(),
        ),
    )
  )
    throw new Error('反映記録が不正です。');
  const ranges = changes
    .map(({ start, before, after }) => ({ start, before, after }))
    .sort((a, b) => a.start - b.start);
  const conflict = ranges.some(
    ({ start, after }, i) =>
      !content.startsWith(after, start) ||
      (i && ranges[i - 1].start + ranges[i - 1].after.length > start),
  );
  (project.draftUndos ??= {})[id] = {
    projectId: project.id,
    id,
    revision: randomUUID(),
    hash: digest(JSON.stringify(doc)),
    changes: ranges,
    conflict: conflict || body.undoConflict === true,
  };
}

export function handle({ c, method, url, body, registrationId }, dependencies = {}) {
  if (url.pathname !== '/api/design' || !['GET', 'POST'].includes(method)) return;
  const storage = dependencies.storage ?? require('../storage/projects.mjs');
  if (method === 'GET') {
    const db = storage.readProjects(c);
    const project = select(db, url.searchParams.get('projectId'));
    const { documents = [], plans = [] } = project;
    const id = url.searchParams.get('id');
    if (id === null) return { documents, plans };
    const item = [...documents, ...plans].find((entry) => entry.id === id);
    if (!item) throw new Error('資料または計画が見つかりません。');
    if (url.searchParams.has('undo')) {
      if (project.id !== db.activeProjectId || !['SPEC', 'DESIGN'].includes(item.type))
        throw new Error('取消対象を確認してください。');
      const record = project.draftUndos?.[id];
      if (
        record &&
        (record.id !== id ||
          record.projectId !== project.id ||
          record.hash !== digest(JSON.stringify(item)))
      )
        throw new Error('反映記録と資料の版が一致しません。');
      return { document: item, record, selectionRevision: db.selectionRevision };
    }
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
      remember(project, doc, body);
      return doc.type === 'SPEC' ? generateSpec(project, doc, previous, trace) : doc;
    }
    return body.type === 'SPEC'
      ? registerOnce(project, 'spec', body, registrationId, save)
      : save();
  });
}
