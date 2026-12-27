import { createHash } from 'node:crypto';

const purposes = ['implementation', 'review', 'security', 'test'];
const knowledgeRelation = 'contributesToChecklist';

// 同じナレッジから複数の項目が追加されても、表へのリンクは1本だけ共有する。
function pruneKnowledgeLinks(project, tableId, items) {
  const sources = new Set(items.map((item) => item.sourceKnowledgeId));
  project.links = project.links.filter(
    (link) =>
      link.toId !== tableId || link.relation !== knowledgeRelation || sources.has(link.fromId),
  );
}

function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + 'を入力してください。');
  return value.trim();
}
function find(rows, id, label) {
  const row = rows.find((x) => x.id === id);
  if (!row) throw new Error(label + 'が見つかりません。');
  return row;
}
function fingerprint(record) {
  return createHash('sha256').update(JSON.stringify(record)).digest('hex');
}

function targets(project) {
  const internal = new Set(
    [...(project.checklists ?? []), ...(project.inspections ?? [])].map((x) => x.id),
  );
  for (const id of project.retiredChecklistIds ?? []) internal.add(id);
  return project.records.filter((x) => !internal.has(x.id));
}

function needsReview(project, run) {
  const target = project.records.find((x) => x.id === run.targetId);
  return !target || fingerprint(target) !== run.targetHash;
}

export function overview(project) {
  return {
    projectId: project.id,
    name: project.name,
    targets: targets(project).map((x) => ({ id: x.id, title: x.title, hash: fingerprint(x) })),
    checklists: project.checklists ?? [],
    inspections: (project.inspections ?? []).map((run) => ({
      ...run,
      needsReview: needsReview(project, run),
    })),
  };
}

function edit(project, input, { createId, upsertRecord }, previous) {
  const title = required(input.title, '表名');
  if (!purposes.includes(input.purpose) || (previous && previous.purpose !== input.purpose))
    throw new Error('用途が正しくありません。');
  if (!Array.isArray(input.items) || !input.items.length) throw new Error('項目が必要です。');
  const seen = new Set();
  const items = input.items.map((item) => {
    const text = required(item?.text, '観点');
    const original =
      item.id === undefined
        ? { id: createId('ITEM') }
        : find(previous?.items ?? [], item.id, '項目');
    const id = original.id;
    if (seen.has(id)) throw new Error('項目IDが重複しています。');
    seen.add(id);
    return { ...original, text };
  });
  const table = previous ?? { id: createId('CHECKLIST') };
  Object.assign(table, { title, purpose: input.purpose, items });
  if (previous) pruneKnowledgeLinks(project, table.id, items);
  if (!previous) project.checklists.push(table);
  upsertRecord(project, { id: table.id, title, specIds: [] });
  return table;
}

export function applyInspection(project, input, trace) {
  const { createId, upsertRecord, linkRecords } = trace;
  project.checklists ??= [];
  project.inspections ??= [];
  if (input.action === 'create') return edit(project, input, trace);
  if (input.action === 'record') {
    const run = find(project.inspections, input.inspectionId, '確認記録');
    if (needsReview(project, run))
      throw new Error('対象が変更または削除されました。再選択してください。');
    const item = find(run.items, input.itemId, '確認項目');
    if (!['pass', 'fail'].includes(input.status))
      throw new Error('適合または不適合を選択してください。');
    const location = required(input.location, '該当箇所');
    const reason = required(input.reason, '確認理由');
    Object.assign(item, { status: input.status, location, reason });
    return run;
  }
  const table = find(project.checklists, input.checklistId, '観点表');
  if (input.action === 'addItem') {
    const text = required(input.text, '観点');
    const sourceKnowledgeId = required(input.sourceKnowledgeId, '出典ID');
    if (!project.records.some((r) => r.id === sourceKnowledgeId && r.type === 'knowledge'))
      throw new Error('このプロジェクトのナレッジを指定してください。');
    const existing = table.items.find((x) => x.text.trim() === text);
    if (existing) return { item: existing, created: false };
    const item = { id: createId('ITEM'), text, sourceKnowledgeId };
    linkRecords(project, {
      fromId: sourceKnowledgeId,
      toId: table.id,
      relation: knowledgeRelation,
    });
    table.items.push(item);
    return { item, created: true };
  }
  if (input.action === 'update') return edit(project, input, trace, table);
  if (input.action === 'delete') {
    // 確認履歴のリンクを残し、現行の項目を示す出典リンクだけを外す。
    pruneKnowledgeLinks(project, table.id, []);
    project.checklists.splice(project.checklists.indexOf(table), 1);
    (project.retiredChecklistIds ??= []).push(table.id);
    return { id: table.id };
  }
  if (input.action !== 'select') throw new Error('操作が正しくありません。');
  if (table.purpose !== input.purpose) throw new Error('用途が一致しません。');
  const target = find(targets(project), input.targetId, '対象');
  const targetHash = fingerprint(target);
  if (input.targetHash !== targetHash)
    throw new Error('対象が変更されました。再読み込みしてください。');
  const run = {
    id: createId('INSPECTION'),
    targetId: target.id,
    targetTitle: target.title,
    targetHash,
    specIds: target.specIds ?? [],
    checklistId: table.id,
    title: table.title,
    purpose: table.purpose,
    items: table.items.map((item) => ({ ...item, status: 'pending' })),
  };
  project.inspections.push(run);
  upsertRecord(project, { id: run.id, title: run.title, specIds: run.specIds });
  linkRecords(project, { fromId: run.id, toId: target.id, relation: 'inspects' });
  linkRecords(project, { fromId: run.id, toId: table.id, relation: 'uses' });
  return run;
}
