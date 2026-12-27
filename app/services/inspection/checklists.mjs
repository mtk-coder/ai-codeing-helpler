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
function fingerprint(project, record) {
  // 共通レコードには設計資料の本文が含まれないため、保存された資料全体も照合する。
  const doc = project.documents?.find((entry) => entry.id === record.id);
  return createHash('sha256')
    .update(JSON.stringify(doc ? [record, doc] : record))
    .digest('hex');
}

function targets(project) {
  const internal = new Set(
    [...(project.checklists ?? []), ...(project.inspections ?? [])].map((x) => x.id),
  );
  for (const id of project.retiredChecklistIds ?? []) internal.add(id);
  return project.records.filter((x) => !internal.has(x.id) && x.status !== 'superseded');
}

function needsReview(project, run) {
  const target = project.records.find((x) => x.id === run.targetId);
  return (
    !target || target.status === 'superseded' || fingerprint(project, target) !== run.targetHash
  );
}

export function overview(project) {
  return {
    projectId: project.id,
    name: project.name,
    targets: targets(project).map((x) => ({
      id: x.id,
      title: x.title,
      hash: fingerprint(project, x),
    })),
    checklists: project.checklists ?? [],
    inspections: (project.inspections ?? []).map((run) => ({
      ...run,
      needsReview: needsReview(project, run),
    })),
  };
}

function applyChanges(table, changes) {
  if (!Array.isArray(changes)) throw new Error('項目の差分が不正です。');
  const edits = new Map();
  const additions = [];
  for (const change of changes) {
    if (change?.id === undefined && !change?.remove) {
      additions.push(change);
      continue;
    }
    find(table.items, change.id, '項目');
    if (edits.has(change.id)) throw new Error('項目IDが重複しています。');
    edits.set(change.id, change);
  }
  return table.items
    .map((item) => edits.get(item.id) ?? item)
    .filter((item) => item.remove !== true)
    .concat(additions);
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
    const isKnowledge = (id) =>
      typeof id === 'string' &&
      id.trim() &&
      project.records.some((r) => r.id === id && r.type === 'knowledge');
    if (!isKnowledge(sourceKnowledgeId))
      throw new Error('このプロジェクトのナレッジを指定してください。');
    const existing = table.items.find((x) => x.text.trim() === text);
    // 旧形式の項目は出典IDだけを保持している。再追加時の出典で置き換えない。
    const item = existing ?? { id: createId('ITEM'), text, sourceKnowledgeId };
    const fromId = item.sourceKnowledgeId;
    const linked = project.links.some(
      (link) =>
        link.fromId === fromId && link.toId === table.id && link.relation === knowledgeRelation,
    );
    if (!linked && isKnowledge(fromId)) {
      linkRecords(project, { fromId, toId: table.id, relation: knowledgeRelation });
    }
    if (!existing) table.items.push(item);
    return { item, created: !existing };
  }
  if (input.action === 'update') {
    if (input.changes !== undefined) {
      if (input.items !== undefined) throw new Error('項目と差分は同時に指定できません。');
      return edit(project, { ...input, items: applyChanges(table, input.changes) }, trace, table);
    }
    return edit(project, input, trace, table);
  }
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
  const targetHash = fingerprint(project, target);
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
