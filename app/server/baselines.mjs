import {
  compareFixed,
  createBaseline,
  fixedItem,
  overview,
  releaseBaseline,
} from '../services/design/baselines.mjs';
import {
  readRequired,
  removeRequired,
  saveRequired,
} from '../services/design/required-materials.mjs';
import { readWithVersions, updateProjects } from '../storage/projects.mjs';
import {
  eraseVersion,
  findVersion,
  inspectVersions,
  keepVersions,
  versionIndex,
} from '../storage/versions.mjs';

// 画面を開いた後に別のタブで作業案件が変わった場合は、読み書きしない。
function active(db, projectId) {
  const project = db.projects.find((p) => p.id === projectId && p.id === db.activeProjectId);
  if (!project) throw new Error('作業中のプロジェクトが変わりました。再読み込みしてください。');
  return project;
}

function open(db, sql, project, id, item) {
  const fixed = fixedItem(project, id, item);
  const version = findVersion(sql, project.id, fixed.item, fixed.version, fixed.until);
  const rows = inspectVersions(sql, db, project, fixed.item).rows.filter(
    (row) => row.digest === fixed.version,
  );
  return { rows, fixed, view: compareFixed(fixed, version, rows[0]?.uses ?? []) };
}

function erase(db, sql, project, { id, item, confirmation, approved }) {
  const { rows, fixed, view } = open(db, sql, project, id, item);
  if (approved !== true || !view.erase || view.erase.confirmation !== confirmation)
    throw new Error('表示した後に内容か使い道が変わりました。開き直して確かめてください。');
  // 同じ内容の版が複数あれば、どれにも値が残らないようにする。
  for (const row of rows)
    if (row.state !== 'erased') eraseVersion(sql, db, project, fixed.item, row);
  return id;
}

const actions = {
  create: (db, sql, project, body) =>
    createBaseline(db, project, body, (...args) => keepVersions(sql, project, ...args)).id,
  release: (db, sql, project, body) => releaseBaseline(db, project, body).id,
  erase,
  require: (db, sql, project, body) => saveRequired(project, body).id,
  unrequire: (db, sql, project, body) => removeRequired(project, body).id,
};

// 固定、解除、本文を消す操作と、必要な資料の一覧の変更は、人が画面で行う。MCP と AI の結果の反映には足さない。
export function handle({ c, method, url, body }) {
  if (url.pathname !== '/api/baselines' || !['GET', 'POST'].includes(method)) return;
  if (!c.sqlite) throw new Error('基準の版は、通常起動でのみ使えます。');
  const view = (db, sql, project) => ({
    ...overview(db, project, versionIndex(sql, project.id)),
    required: readRequired(project),
  });
  if (method === 'GET')
    return readWithVersions(c, (db, sql) => {
      const project = active(db, url.searchParams.get('projectId'));
      const id = url.searchParams.get('id');
      if (id === null) return view(db, sql, project);
      return open(db, sql, project, id, url.searchParams.get('item')).view;
    });
  return updateProjects(c, (db, sql) => {
    const project = active(db, body?.projectId);
    if (!Object.hasOwn(actions, body.action)) throw new Error('不明な操作です。');
    const done = actions[body.action](db, sql, project, body);
    return { done, ...view(db, sql, project) };
  });
}
