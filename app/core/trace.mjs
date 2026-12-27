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

// 起点の上流と下流を別々に探索し、共有タスクから他仕様の別作業へは広げない。
export function related(project, id) {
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
