import { randomUUID } from 'node:crypto';

export function createId(prefix) {
  if (typeof prefix !== 'string' || !/^[A-Z][A-Z0-9]*$/.test(prefix))
    throw new Error('IDの種別が不正です。');
  return prefix + '-' + randomUUID();
}

function find(project, id) {
  const record = project.records.find((r) => r.id === id);
  if (!record) throw new Error('対象IDが見つかりません。');
  return record;
}
const nonempty = (s) => typeof s === 'string' && s.trim().length > 0;

export function upsertRecord(project, record) {
  const { id, title } = record;
  if (!nonempty(id) || !nonempty(title) || project.retiredIds?.includes(id))
    throw new Error('IDまたはタイトルが不正です。');
  const index = project.records.findIndex((r) => r.id === id);
  const next = { specIds: [], ...project.records[index], ...record };
  if (
    !Array.isArray(next.specIds) ||
    !next.specIds.every(
      (s) => nonempty(s) && s.startsWith('SPEC-') && !project.retiredIds?.includes(s),
    )
  )
    throw new Error('仕様IDが不正です。');
  next.specIds = [...new Set(next.specIds)];
  if (index < 0) project.records.push(next);
  else project.records[index] = next;
  return next;
}

export function removeRecord(project, id) {
  find(project, id);
  (project.retiredIds ??= []).push(id);
  project.records = project.records.filter((r) => r.id !== id);
  for (const record of project.records)
    record.specIds = (record.specIds ?? []).filter((s) => s !== id);
  project.links = project.links.filter((l) => l.fromId !== id && l.toId !== id);
}

export function linkRecords(project, { fromId, toId, relation }) {
  find(project, fromId);
  find(project, toId);
  if (fromId === toId || !nonempty(relation)) throw new Error('関連が不正です。');
  const existing = project.links.find(
    (l) => l.fromId === fromId && l.toId === toId && l.relation === relation,
  );
  if (existing) return existing;
  const link = { fromId, toId, relation };
  project.links.push(link);
  return link;
}

// 旧版のテスト索引は設計・変更の仕様の和集合を持つ。保存履歴には触れず、
// 検索用に共通仕様と明示的な直接関連だけを採用する。
export function searchView(project) {
  if (!project.testCases?.length) return project;
  const byId = new Map(project.records.map((r) => [r.id, r]));
  const direct = new Map();
  for (const { fromId, toId, relation } of project.links) {
    if (!relation?.trim()) continue;
    if (!direct.has(fromId)) direct.set(fromId, new Set());
    direct.get(fromId).add(toId);
  }
  const excluded = new Set();
  const replacements = new Map();
  for (const row of project.testCases) {
    const change = byId.get(row.changeId),
      design = byId.get(row.designId);
    const shared = (change?.specIds ?? []).filter((id) => design?.specIds?.includes(id));
    const linked =
      direct.get(row.changeId)?.has(row.designId) || direct.get(row.designId)?.has(row.changeId);
    if (!change || !design || (!shared.length && !linked)) {
      excluded.add(row.id);
      for (const run of row.runs ?? []) excluded.add(run.id);
      continue;
    }
    const specIds = (row.specIds ?? []).filter((id) => shared.includes(id));
    const index = byId.get(row.id);
    if (index) replacements.set(row.id, { ...index, specIds });
    for (const run of row.runs ?? []) {
      const title = (row.title ?? index?.title ?? row.id) + ' / 実行履歴 ' + run.executedAt;
      replacements.set(run.id, { id: run.id, title, caseId: row.id, historical: true, specIds });
    }
  }
  return {
    records: project.records
      .filter((r) => !excluded.has(r.id))
      .map((r) => replacements.get(r.id) ?? r),
    links: project.links.filter((l) => !excluded.has(l.fromId) && !excluded.has(l.toId)),
  };
}

// 起点の上流と下流を別々に探索し、共有タスクから他仕様の別作業へは広げない。
export function related(source, id) {
  const project = searchView(source);
  find(project, id);
  const forward = new Map(),
    reverse = new Map();
  function edge(a, b) {
    if (!forward.has(a)) forward.set(a, []);
    if (!reverse.has(b)) reverse.set(b, []);
    forward.get(a).push(b);
    reverse.get(b).push(a);
  }
  for (const l of project.links) edge(l.fromId, l.toId);
  for (const r of project.records) for (const spec of r.specIds ?? []) edge(spec, r.id);
  function walk(graph) {
    const seen = new Set([id]);
    for (const key of seen) for (const next of graph.get(key) ?? []) seen.add(next);
    return seen;
  }
  const ids = new Set([...walk(forward), ...walk(reverse)]);
  return {
    records: project.records.filter((r) => ids.has(r.id)),
    links: project.links.filter((l) => ids.has(l.fromId) && ids.has(l.toId)),
  };
}
