import { phaseGate } from '../services/tasks/phase-gate.mjs';
import { enabled } from '../services/review/tools.mjs';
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
  function resultFor(db, project, tasks) {
    const result = progress(tasks);
    if (db.activeProjectId !== project.id || !project.localBranchLinks?.length) return result;
    const { selectedContext } = require('../services/projects/git-selection.mjs');
    let repo;
    try {
      repo = selectedContext(c, db, project.id, project.directory);
    } catch {
      return result;
    }
    const { localState, describeLinks, tips } = require('../services/tasks/local-tree.mjs');
    const state = localState(project, input.planId, repo);
    if (!state.links.length) return result;
    let details;
    try {
      details = describeLinks(state, tips(project.directory), db.selectionRevision);
    } catch {
      // Git の読み取り失敗でタスク本体の編集を止めない。
      return result;
    }
    for (const task of result.tasks) {
      const saved = details.filter((link) => link.taskId === task.id);
      if (saved.length) {
        task.localBranches = saved.map((l) => l.ref);
        task.localBranchDetails = saved;
      }
    }
    return result;
  }
  if (method === 'GET') {
    const db = store.readProjects(c);
    if (input.phaseGate === '1') {
      const project = db.projects.find(
        (p) => p.id === input.projectId && p.id === db.activeProjectId,
      );
      if (!project) throw new Error('作業案件を確認してください。');
      return {
        projectId: project.id,
        phases: enabled(project, 'check_phase_gate') ? phaseGate(project) : null,
      };
    }
    const { project, current } = select(db);
    return resultFor(db, project, current);
  }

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
    if (input.action === 'generate' && plan.material) return resultFor(db, project, current);
    const tasks = changeTasks(plan, current, input, trace.createId);
    const previous = new Map(current.map((task) => [task.id, task]));
    if (input.action === 'delete') {
      trace.removeRecord(project, input.taskId);
      if (project.localBranchLinks)
        project.localBranchLinks = project.localBranchLinks.filter(
          (l) => l.taskId !== input.taskId,
        );
    }
    for (const task of tasks) {
      const old = previous.get(task.id);
      if (old && task.id !== input.taskId) continue;
      indexTask(project, task, trace, !old);
    }
    project.tasks = [...(project.tasks ?? []).filter((task) => task.planId !== plan.id), ...tasks];
    const result = resultFor(db, project, tasks);
    if (input.action === 'resume') result.resumed = previous.get(input.taskId).checkpoint;
    return result;
  });
}
