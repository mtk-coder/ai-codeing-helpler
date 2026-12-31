import assert from 'node:assert/strict';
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
      stepId: p.steps[0].id,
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

export function traceApi(server) {
  return async (path, body) => {
    const response = await server.request('/api/' + path, body);
    assert.equal(response.status, 200);
    return response.json();
  };
}

// 利用者と同じ観点表 API で対象版を取得し、同じ記録の不適合を解消する。
export async function reviewWriter(api, projectId) {
  const post = (body) => api('inspection', { projectId, ...body });
  const table = await post({
    action: 'create',
    title: '工程の整合性',
    purpose: 'review',
    items: [{ text: '注文条件' }],
  });
  const runs = new Map();
  return async (targetId, status) => {
    if (!runs.has(targetId)) {
      const { targets } = await api('inspection?projectId=' + projectId);
      const run = await post({
        action: 'select',
        purpose: 'review',
        checklistId: table.id,
        targetId,
        targetHash: targets.find((t) => t.id === targetId).hash,
      });
      runs.set(targetId, run.id);
    }
    return post({
      action: 'record',
      inspectionId: runs.get(targetId),
      itemId: table.items[0].id,
      status,
      location: targetId,
      reason: status === 'fail' ? '注文条件が不足' : '要件と合致',
    });
  };
}

// 各階層にだけ不適合がある場合、同時に残る場合、解消した場合を同じ順序で確認する。
export async function reviewSequence(write, plan, taskId, check) {
  const stepId = plan.steps[0].id;
  await write(plan.id, 'fail');
  await check('失敗', 1, [plan.id]);
  await write(plan.id, 'pass');
  await check('合格', 1, []);
  await write(stepId, 'fail');
  await check('失敗', 2, [stepId]);
  await write(taskId, 'pass');
  await write(plan.id, 'fail');
  await check('失敗', 3, [plan.id, stepId]);
  await write(stepId, 'pass');
  await check('失敗', 3, [plan.id]);
  await write(plan.id, 'pass');
  await write(taskId, 'fail');
  await check('失敗', 3, [taskId]);
  await write(taskId, 'pass');
  await check('合格', 3, []);
}
