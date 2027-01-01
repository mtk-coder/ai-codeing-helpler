import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { enabled, taskSourcesAllowed } from '../review/tools.mjs';

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const filled = (s) => typeof s === 'string' && s.trim().length > 0;
const list = (rows) => (Array.isArray(rows) ? rows : []);

function one(rows, id, projectId) {
  if (!filled(id)) return;
  const matches = list(rows).filter((row) => row?.id === id);
  const row = matches[0];
  if (
    matches.length === 1 &&
    !row.deleted &&
    !row.deletedAt &&
    (row.projectId === undefined || row.projectId === projectId)
  )
    return row;
}

function issue(status, kind, sourceId, reason) {
  return { status, kind, sourceId: filled(sourceId) ? sourceId : '', reason };
}

// #62 と同じ優先順。明示解除・削除時に別の表へフォールバックしない。
function selectTable(project, task, step) {
  const tables = list(project.checklists).filter(
    (t) =>
      t?.purpose === 'implementation' &&
      !t.deleted &&
      !t.deletedAt &&
      (t.projectId === undefined || t.projectId === project.id) &&
      !project.retiredChecklistIds?.includes(t.id),
  );
  const owners = [task, step, project.defaults];
  const choice = owners.findIndex((row) => row?.checklistIds?.implementation !== undefined);
  if (choice < 0 && tables.length > 1)
    return {
      problem: issue(
        'unchecked',
        'viewpoint',
        '',
        '実装観点表の候補が複数あります。選択してください。',
      ),
    };
  const id = choice < 0 ? tables[0]?.id : owners[choice].checklistIds.implementation;
  if (id == null) return { problem: issue('unset', 'viewpoint', '', '実装観点表が未設定です。') };
  const table = one(project.checklists, id, project.id);
  if (!table || !tables.includes(table))
    return {
      problem: issue('inconsistent', 'viewpoint', id, '指定の実装観点表を利用できません。'),
    };
  return { table, choice };
}

// 照合した根拠が後から変わったかを、資料ごとに確かめるための版。
export const lineVersion = (source, content) => hash([source.title, source.version, content]);
export const tableVersion = (table) =>
  hash([table.title, table.version, list(table.items).map((i) => [i?.id, i?.text, i?.version])]);

function addLines(evidence, kind, source, content) {
  const version = lineVersion(source, content);
  let section = '';
  for (const [index, line] of content.split(/\r\n?|\n/).entries()) {
    if (!filled(line)) continue;
    const heading = /^ {0,3}#{1,6}\s+(.+)/.exec(line);
    if (heading) {
      section = heading[1].trim().slice(0, 80);
      continue;
    }
    const location = [source.title, section, index + 1 + '行目'].filter(Boolean).join(' / ');
    evidence.push({
      kind,
      sourceId: source.id,
      version,
      location,
      excerpt: line.trim().slice(0, 240),
    });
  }
}

export function collectChatEvidence(db, { projectId, taskId, ruleIds } = {}) {
  const evidence = [],
    issues = [];
  const ids = list(ruleIds).filter(filled);
  const project = db?.activeProjectId === projectId && one(db?.projects, projectId, projectId);
  const task = project && one(project.tasks, taskId, projectId);
  const plan = task && one(project.plans, task.planId, projectId);
  const step = task && one(plan?.steps, task.stepId, projectId);
  const selectionRevision = db?.selectionRevision;
  if (!Number.isSafeInteger(selectionRevision) || selectionRevision < 0)
    issues.push(issue('unchecked', 'spec', taskId, '案件の切替世代を確認できません。'));
  let choice;
  if (!task || (task.stepId && !step) || (task.planId && !plan)) {
    issues.push(
      issue('inconsistent', 'spec', taskId, '作業案件、タスクと実装計画を再確認してください。'),
    );
  } else if (
    !taskSourcesAllowed(project, taskId) ||
    !['get_task', 'search_spec', 'get_rules', 'get_viewpoints'].every((name) =>
      enabled(project, name),
    )
  ) {
    issues.push(issue('unchecked', 'spec', '', '根拠の参照をTool設定で許可してください。'));
  } else {
    function readSources(kind, sourceIds, rows, field) {
      if (!list(sourceIds).length) {
        issues.push(
          issue('unset', kind, '', kind === 'spec' ? '仕様書が未設定です。' : '規約が未設定です。'),
        );
        return;
      }
      const seen = new Set();
      for (const id of sourceIds) {
        const row = one(rows, id, projectId);
        if (seen.has(id) || !row || (kind === 'spec' && row.type !== 'SPEC')) {
          issues.push(issue('inconsistent', kind, id, '案件内の出典を一意に特定できません。'));
          continue;
        }
        seen.add(id);
        const before = evidence.length;
        if (filled(row[field])) addLines(evidence, kind, row, row[field]);
        if (before === evidence.length)
          issues.push(issue('unchecked', kind, id, '本文を確認できません。'));
      }
    }
    readSources('spec', task.specIds, project.documents, 'content');
    const designs = list(project.documents).filter(
      (d) =>
        d.type === 'DESIGN' &&
        list(d.specIds ?? d.sourceIds).some((id) => list(task.specIds).includes(id)),
    );
    if (designs.length && !enabled(project, 'search_design'))
      issues.push(issue('unchecked', 'design', '', '設計の参照をTool設定で許可してください。'));
    else if (designs.length)
      readSources(
        'design',
        designs.map((d) => d.id),
        project.documents,
        'content',
      );
    const selection = selectTable(project, task, step);
    choice = selection.choice;
    if (selection.problem) issues.push(selection.problem);
    else {
      const { table } = selection;
      const items = list(table.items);
      const version = tableVersion(table);
      const seen = new Set();
      if (!items.length)
        issues.push(issue('unset', 'viewpoint', table.id, '確認項目が未設定です。'));
      for (const item of items) {
        if (
          !filled(item?.id) ||
          seen.has(item.id) ||
          !filled(item.text) ||
          (item.projectId !== undefined && item.projectId !== projectId) ||
          (item.checklistId !== undefined && item.checklistId !== table.id)
        ) {
          issues.push(
            issue('inconsistent', 'viewpoint', table.id, '確認項目を一意に特定できません。'),
          );
          continue;
        }
        seen.add(item.id);
        evidence.push({
          kind: 'viewpoint',
          sourceId: table.id,
          checklistId: table.id,
          itemId: item.id,
          version,
          location: '観点表 ' + table.id + ' / 項目 ' + item.id,
          excerpt: item.text.trim().slice(0, 240),
        });
      }
    }
    readSources('rule', ruleIds, project.aiRules?.rules, 'text');
  }
  const version = hash([
    selectionRevision,
    projectId,
    taskId,
    project?.directory,
    project?.toolSettings,
    task?.title,
    ...(task?.description ? [task.description] : []),
    task?.planId,
    task?.stepId,
    task?.ruleIds,
    project?.defaults?.ruleIds,
    choice,
    ids,
    evidence,
    issues,
  ]);
  return {
    selectionRevision,
    projectId,
    taskId,
    ruleIds: ids,
    version,
    evidence: evidence.map((row, i) => ({ id: hash([version, i]), ...row })),
    issues,
  };
}

export function validateChatEvidence(db, { snapshot, evidenceIds } = {}) {
  if (!snapshot || typeof snapshot !== 'object')
    return { ok: false, issues: [issue('unchecked', 'spec', '', '収集結果がありません。')] };
  const current = collectChatEvidence(db, snapshot);
  const issues = [...current.issues];
  if (!isDeepStrictEqual(current, snapshot))
    issues.push(
      issue(
        'inconsistent',
        'spec',
        current.taskId,
        '案件・タスクまたは根拠が変わりました。再収集してください。',
      ),
    );
  const known = new Set(current.evidence.map((row) => row.id));
  if (!list(evidenceIds).length)
    issues.push(issue('unchecked', 'spec', '', '根拠を指定してください。'));
  else if (
    new Set(evidenceIds).size !== evidenceIds.length ||
    Array.from(evidenceIds).some((id) => !known.has(id))
  )
    issues.push(issue('inconsistent', 'spec', '', '根拠の参照が不明または重複しています。'));
  return { ok: issues.length === 0, issues };
}
