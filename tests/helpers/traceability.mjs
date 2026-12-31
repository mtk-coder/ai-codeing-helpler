import { openRegistry, updateProjects } from '../../app/storage/projects.mjs';
import * as trace from '../../app/core/trace.mjs';
import { editDocument, createPlan } from '../../app/services/design/catalog.mjs';

export function seed(repo, home) {
  const c = openRegistry(null, home);
  const project = {
    id: 'PROJECT-local',
    directory: repo,
    name: '受注管理',
    records: [],
    links: [],
  };
  function doc(type, title, content, sourceIds = []) {
    return editDocument(project, { action: 'create', type, title, content, sourceIds }, trace);
  }
  const spec = doc('SPEC', '注文の確定', '在庫を確認して注文を確定する。');
  const other = doc('SPEC', '配送先の変更', '出荷前のみ変更できる。');
  const design = doc('DESIGN', '注文画面', '確定操作で在庫を照合する。', [spec.id]);
  doc('FLOW', '在庫の分岐', '不足時はメッセージを表示。', [design.id]);
  const extra = doc('DESIGN', '入力項目', '住所と郵便番号を入力する。');
  const second = doc('DESIGN', '保存条件', '必須項目を検査する。');
  const plan = createPlan(
    project,
    { title: '注文の実装', sourceIds: [spec.id], steps: [{ title: '確認' }] },
    trace,
  );
  const another = createPlan(
    project,
    { title: '別計画', sourceIds: [spec.id], steps: [{ title: '登録' }] },
    trace,
  );
  project.tasks = [plan, another].map((p) =>
    trace.upsertRecord(project, {
      id: trace.createId('TASK'),
      planId: p.id,
      specIds: [spec.id],
      title: p.title,
      status: 'pending',
    }),
  );
  for (const task of project.tasks)
    trace.linkRecords(project, { fromId: task.planId, toId: task.id, relation: 'hasTask' });
  updateProjects(c, (db) => {
    db.projects.push(project);
    db.activeProjectId = project.id;
  });
  return { c, projectId: project.id, plan, another, spec, other, design, extra, second, project };
}
