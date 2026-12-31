import { current } from './testing.mjs';
import { needsReview } from '../services/inspection/checklists.mjs';
import { enabled } from '../services/review/tools.mjs';
import { suggestNextTask } from '../services/review/next-task.mjs';

export function dashboard(project) {
  const tests = { pending: [], mismatch: [], failed: [], unknown: [], passed: 0 };
  for (const row of project.testCases ?? []) {
    const target = { id: row.id, title: row.title };
    const last = row.runs?.at(-1);
    if (!Array.isArray(row.specIds) || !Array.isArray(row.runs) || !current(project, row))
      tests.unknown.push(target);
    else if (row.status === 'pending' && row.runs?.length === 0) tests.pending.push(target);
    else if (!last || last.status !== row.status) tests.unknown.push(target);
    else if (
      row.status === 'passed' &&
      Object.hasOwn(last, 'actual') &&
      Array.isArray(last.diff) &&
      last.diff.length === 0
    )
      tests.passed++;
    else if (
      row.status === 'failed' &&
      Object.hasOwn(last, 'actual') &&
      Array.isArray(last.diff) &&
      last.diff.length
    )
      tests.mismatch.push(target);
    else if (row.status === 'failed' && last.error !== undefined) tests.failed.push(target);
    else tests.unknown.push(target);
  }
  const inspections = (project.inspections ?? []).filter((r) => r.purpose === 'review');
  const reviewed = inspections.filter(
    (r) =>
      !needsReview(project, r) &&
      r.items?.length &&
      r.items.every((i) => ['pass', 'fail'].includes(i.status)),
  ).length;
  const docs = (project.documents ?? []).filter(
    (d) => !d.deleted && !d.deletedAt && (!d.projectId || d.projectId === project.id),
  );
  const specs = docs.filter((d) => d.type === 'SPEC');
  const linked = new Set(
    docs.filter((d) => d.type === 'DESIGN').flatMap((d) => d.specIds ?? d.sourceIds ?? []),
  );
  return {
    design: [specs.filter((d) => linked.has(d.id)).length, specs.length],
    review: [reviewed, inspections.length],
    tests,
    total: project.testCases?.length ?? 0,
    next: enabled(project, 'suggest_next_task') ? suggestNextTask(project) : { disabled: true },
  };
}
