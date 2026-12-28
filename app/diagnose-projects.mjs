import { isDeepStrictEqual } from 'node:util';
import { context } from './integrations/git.mjs';
import { readProjects, invalidReferences } from './storage/projects.mjs';

// 本文・タイトル・ディレクトリ・参照先の所属情報は出力しない。
function taskIssues(project) {
  const tasks = project.tasks ?? [];
  const plans = project.plans ?? [];
  const taskIds = new Set([
    ...tasks.map((t) => t.id),
    ...project.records.filter((r) => r.id.startsWith('TASK-')).map((r) => r.id),
  ]);
  const issues = [];
  const unique = (rows, id) => {
    const matches = rows.filter((r) => r.id === id);
    if (matches.length === 1) return matches[0];
  };
  const clean = (ids) =>
    Array.isArray(ids) &&
    ids.length > 0 &&
    new Set(ids).size === ids.length &&
    ids.every((id) => id.startsWith('SPEC-') && unique(project.records, id));
  for (const id of taskIds) {
    const task = unique(tasks, id);
    const indexed = unique(project.records, id);
    if (
      !task ||
      !indexed ||
      !clean(task.specIds) ||
      !isDeepStrictEqual(task.specIds, indexed.specIds)
    ) {
      issues.push({ id, check: 'TASK' });
    }
    if (!task) continue;
    const planId = task.planId;
    const plan = unique(plans, planId);
    const planRecord = unique(project.records, planId);
    const links = project.links.filter((l) => l.toId === id && l.relation === 'hasTask');
    if (
      !plan ||
      !planRecord ||
      !clean(plan.specIds) ||
      !isDeepStrictEqual(plan.specIds, planRecord.specIds) ||
      (indexed?.planId !== undefined && indexed.planId !== planId) ||
      !isDeepStrictEqual(task.specIds, plan.specIds) ||
      links.length !== 1 ||
      links[0].fromId !== planId
    ) {
      issues.push({ id, planId, check: 'PLAN/hasTask' });
    }
  }
  return issues;
}

try {
  const [repo, projectId] = process.argv.slice(2);
  if (!repo || !projectId) throw new Error();
  const project = readProjects(context(repo)).projects.find((p) => p.id === projectId);
  if (!project) throw new Error();
  const issues = [...invalidReferences(project), ...taskIssues(project)];
  console.log(JSON.stringify(issues));
  if (issues.length) process.exitCode = 1;
} catch {
  console.error('診断できません。起動対象、プロジェクトID、登録簿の形式を確認してください。');
  process.exitCode = 2;
}
