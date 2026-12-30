import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { changeTasks, progress, indexTask } from '../services/tasks/plan.mjs';

// 共通ストアはタスク API を使用するときだけロードする。
const require = createRequire(import.meta.url);

export function handle(args, services) {
  const { c, method, url, body } = args;
  if (url.pathname === '/api/tasks/branches')
    return import('./branches.mjs').then((module) => module.handle(args));
  if (url.pathname === '/api/tasks/branch-proposals') {
    const file = new URL('./branch-proposals.mjs', import.meta.url);
    if (existsSync(file)) return import(file.href).then((module) => module.handle(args));
  }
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
    // 自動計画の工程は生成済みの履歴。削除したタスクを復元しない。
    if (input.action === 'generate' && plan.material) return progress(current);
    const tasks = changeTasks(plan, current, input, trace.createId);
    const previous = new Map(current.map((task) => [task.id, task]));
    if (input.action === 'delete') trace.removeRecord(project, input.taskId);
    for (const task of tasks) {
      const old = previous.get(task.id);
      if (old && task.id !== input.taskId) continue;
      indexTask(project, task, trace, !old);
    }
    project.tasks = [...(project.tasks ?? []).filter((task) => task.planId !== plan.id), ...tasks];
    const result = progress(tasks);
    if (input.action === 'resume') result.resumed = previous.get(input.taskId).checkpoint;
    return result;
  });
}
