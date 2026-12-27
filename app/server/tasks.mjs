import { createRequire } from 'node:module';
import { changeTasks, progress } from '../services/tasks/plan.mjs';

// 共通ストアはタスク API を使用するときだけロードする。
const require = createRequire(import.meta.url);

export function handle({ c, method, url, body }, services) {
  if (url.pathname !== '/api/tasks' || !['GET', 'POST'].includes(method)) return;
  const store = services ?? require('../storage/projects.mjs');
  const input = method === 'GET' ? Object.fromEntries(url.searchParams) : body;

  function select(db) {
    const project = db.projects.find((row) => row.id === (input.projectId ?? db.activeProjectId));
    if (!project) throw new Error('プロジェクトがありません');
    const plan = project.plans?.find((row) => row.id === input.planId);
    if (!plan) throw new Error('実装計画がありません');
    const current = (project.tasks ?? []).filter((task) => task.planId === plan.id);
    return { project, plan, current };
  }
  if (method === 'GET') return progress(select(store.readProjects(c)).current);

  const trace = services ?? require('../core/trace.mjs');
  return store.updateProjects(c, (db) => {
    const { project, plan, current } = select(db);
    if (
      input.action === 'delete' &&
      project.records.some(
        (record) =>
          record.id.startsWith('CHANGE-') &&
          record.taskId === input.taskId &&
          record.status === 'proposed',
      )
    )
      throw new Error('未処理の変更案があるタスクは削除できません。');
    const tasks = changeTasks(plan, current, input, trace.createId);
    const previous = new Map(current.map((task) => [task.id, task]));
    if (input.action === 'delete') trace.removeRecord(project, input.taskId);
    for (const task of tasks) {
      const old = previous.get(task.id);
      if (old && task.id !== input.taskId) continue;
      const { id, title, specIds, status, planId, stepId } = task;
      trace.upsertRecord(project, { id, title, specIds, status, planId, stepId });
      if (!old) trace.linkRecords(project, { fromId: plan.id, toId: id, relation: 'hasTask' });
    }
    project.tasks = [...(project.tasks ?? []).filter((task) => task.planId !== plan.id), ...tasks];
    const result = progress(tasks);
    if (input.action === 'resume') result.resumed = previous.get(input.taskId).checkpoint;
    return result;
  });
}
