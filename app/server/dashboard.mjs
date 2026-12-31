import { conditions, current } from '../services/testing/current.mjs';
import { needsReview } from '../services/inspection/checklists.mjs';
import { enabled } from '../services/review/tools.mjs';
import { localRows, suggestNextTask } from '../services/review/next-task.mjs';

// 同一対象・同一表の再確認は最新だけを数える。不合格も判定済みに含む。
function reviewProgress(project) {
  const latest = new Map();
  for (const run of localRows(project, project.inspections)) {
    if (run.purpose === 'review') latest.set(JSON.stringify([run.targetId, run.checklistId]), run);
  }
  const reviewed = [...latest.values()].filter((run) => {
    const table = project.checklists.find(
      (t) => t.id === run.checklistId && t.purpose === 'review',
    );
    if (
      !run.targetHash ||
      !run.items?.length ||
      table?.items?.length !== run.items.length ||
      needsReview(project, run)
    )
      return false;
    const saved = new Map(run.items.map((item) => [item.id, item]));
    return table.items.every((item) => {
      const prior = saved.get(item.id);
      return prior && prior.text === item.text && ['pass', 'fail'].includes(prior.status);
    });
  });
  return [reviewed.length, latest.size];
}

// 現行ケースの再生成で置換された旧版のみを除外し、同条件の現行失敗は残す。
function activeCases(project) {
  const replacements = new Set();
  const cases = [];
  for (const row of localRows(project, project.testCases).reverse()) {
    const known = row.sourceHash && Array.isArray(row.specIds);
    const valid = known && current(project, row);
    if (known) {
      const key = JSON.stringify([row.changeId, row.designId, row.title, conditions(row)]);
      if (!valid && replacements.has(key)) continue;
      if (valid) replacements.add(key);
    }
    cases.push({ row, valid });
  }
  return cases.reverse();
}

export function dashboard(source) {
  const project = { ...source };
  for (const name of ['documents', 'records', 'links', 'checklists'])
    project[name] = localRows(source, source[name]);
  const cases = activeCases(project);
  const tests = { pending: [], mismatch: [], failed: [], unknown: [], passed: 0 };
  for (const { row, valid } of cases) {
    const target = { id: row.id, title: row.title };
    if (!valid || row.proposal?.incomplete || !Array.isArray(row.runs)) {
      tests.unknown.push(target);
      continue;
    }
    const last = localRows(project, row.runs).findLast(
      (run) =>
        (!Object.hasOwn(run, 'caseId') || run.caseId === row.id) &&
        (!Object.hasOwn(run, 'changeId') || run.changeId === row.changeId),
    );
    if (row.status === 'pending' && row.runs.length === 0) tests.pending.push(target);
    else if (!last?.id || (last.status !== row.status && last.status !== 'failed'))
      tests.unknown.push(target);
    else if (
      last.status === 'passed' &&
      Object.hasOwn(last, 'actual') &&
      Array.isArray(last.diff) &&
      last.diff.length === 0
    )
      tests.passed++;
    else if (
      last.status === 'failed' &&
      Object.hasOwn(last, 'actual') &&
      Array.isArray(last.diff) &&
      last.diff.length
    )
      tests.mismatch.push(target);
    else if (last.status === 'failed' && last.error !== undefined) tests.failed.push(target);
    else tests.unknown.push(target);
  }
  const docs = project.documents;
  const specs = docs.filter((d) => d.type === 'SPEC');
  const linked = new Set(
    docs.filter((d) => d.type === 'DESIGN').flatMap((d) => d.specIds ?? d.sourceIds ?? []),
  );
  return {
    design: [specs.filter((d) => linked.has(d.id)).length, specs.length],
    review: reviewProgress(project),
    tests,
    total: cases.length,
    next: enabled(project, 'suggest_next_task') ? suggestNextTask(project) : { disabled: true },
  };
}
