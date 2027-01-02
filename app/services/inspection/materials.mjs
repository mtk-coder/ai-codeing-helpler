import { materialsDigest, soundMaterials, textVersion } from '../../core/version.mjs';

// 変更案を人が確認した時の、関係する設計資料の版。確認記録の materials に控え、後の変更を見分ける。
// 本文は写さず、資料の ID と照合値だけを残す。AI や外部へ送る結果には含めない。
const kinds = {
  SPEC: '仕様書',
  DESIGN: '設計書',
  FLOW: 'フロー図',
  SEQ: 'シーケンス図',
  CLASS: 'クラス図',
};
const list = (value) => (Array.isArray(value) ? value : []);
const live = (project, row) =>
  !!row &&
  !row.deleted &&
  !row.deletedAt &&
  (!Object.hasOwn(row, 'projectId') || row.projectId === project.id);

// 同じ資料を多くの記録が参照しても、本文が変わらない間は計算し直さない。
const computed = new WeakMap();
function version(doc) {
  const known = computed.get(doc);
  if (known?.content === doc.content) return known.value;
  const value = textVersion(doc.content);
  computed.set(doc, { content: doc.content, value });
  return value;
}

function readable(project) {
  const found = new Map();
  for (const doc of list(project.documents))
    if (live(project, doc) && Object.hasOwn(kinds, doc.type) && typeof doc.content === 'string')
      found.set(doc.id, doc);
  return found;
}

// 計画の出典に設計書がある場合は、同じ仕様を持つ設計書すべてには広げない。関係の薄い資料の変更で、
// 確認が古くなりすぎるため。
function relatedIds(project, change, docs) {
  // AI の変更案は、承認済みの分も含め、ブロックの根拠に挙げた資料だけを使う。
  const blocks = [...list(change.approvals).flatMap((part) => list(part?.blocks)), ...list(change.blocks)];
  const cited = blocks.flatMap((block) =>
    list(block?.chat?.references)
      .filter((row) => ['spec', 'design'].includes(row.kind))
      .map((row) => row.sourceId),
  );
  if (cited.length) return cited;
  // 根拠の記録がない変更案は、仕様、計画の出典、人が直接結び付けた資料を使う。
  const task = list(project.tasks).find((row) => live(project, row) && row.id === change.taskId);
  const plan = list(project.plans).find(
    (row) => live(project, row) && row.id === (task?.planId ?? change.planId),
  );
  const own = new Set([change.id, task?.id].filter(Boolean));
  const specIds = [...list(change.specIds), ...list(task?.specIds)];
  // 仕様書から自動で作った計画は、設計書を出典に持たない。その場合は同じ仕様を持つ設計書で補う。
  const designs = list(plan?.sourceIds).some((id) => docs.get(id)?.type === 'DESIGN')
    ? []
    : [...docs.values()].filter(
        (doc) => doc.type === 'DESIGN' && list(doc.specIds).some((id) => specIds.includes(id)),
      );
  return [
    ...specIds,
    ...designs.map((doc) => doc.id),
    ...list(plan?.sourceIds),
    ...list(project.traceLinks)
      .filter(
        (row) => live(project, row) && row.column === 'implementation' && own.has(row.targetId),
      )
      .map((row) => row.specId),
    ...list(project.links).flatMap((row) =>
      !live(project, row) ? [] : own.has(row.fromId) ? row.toId : own.has(row.toId) ? row.fromId : [],
    ),
  ];
}

export function noteMaterials(project, change) {
  const docs = readable(project);
  const ids = [...new Set(relatedIds(project, change, docs))].filter((id) => docs.has(id)).sort();
  const materials = Object.fromEntries(ids.map((id) => [id, version(docs.get(id))]));
  return { materials, materialsDigest: materialsDigest(materials) };
}

// 確認を始めた後に本文が変わった資料を返す。変更がないか、控えのない以前の記録なら null。
// 控えが壊れていれば、変わっていないと確かめられないため、変更があったものとして扱う。
export function materialChange(project, run) {
  if (run.materials === undefined && run.materialsDigest === undefined) return null;
  if (!soundMaterials(run)) return { unreadable: true, materials: [] };
  const docs = readable(project);
  const materials = Object.entries(run.materials).flatMap(([id, noted]) => {
    const doc = docs.get(id);
    if (doc && version(doc) === noted) return [];
    const name = kinds[id.split('-')[0]] ?? '資料';
    return [
      doc
        ? { id, label: kinds[doc.type] + '「' + (doc.title ?? id) + '」' }
        : { id, label: '読めないか削除された' + name + '（' + id + '）', missing: true },
    ];
  });
  return materials.length ? { materials } : null;
}
