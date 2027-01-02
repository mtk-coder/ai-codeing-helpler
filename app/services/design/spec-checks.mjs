import { digest } from '../../core/patch.mjs';
import { textVersion } from '../../core/version.mjs';
import { history, index, sign } from '../projects/signoffs.mjs';
import { hasRevision } from '../review/spec-change.mjs';

// 設計書ごとに、人が確認した仕様書の版（本文の指紋）を designChecks に残す。
// 資料の本体に足すと、確認しただけでレビューやテストの結果が古くなるため、分けて保存する。
const live = (project, row) =>
  row &&
  !row.deleted &&
  !row.deletedAt &&
  (!Object.hasOwn(row, 'projectId') || row.projectId === project.id);

export const specVersion = (doc) =>
  typeof doc.content === 'string' ? textVersion(doc.content) : null;

// stale: 確認後に仕様が変わった、unrecorded: どの版で確認したか記録がない、
// ok: 現在の版で確認済み、none: 対応する仕様書がない
export function designChecks(project) {
  const documents = (project.documents ?? []).filter((doc) => live(project, doc));
  const specs = new Map(documents.filter((d) => d.type === 'SPEC').map((d) => [d.id, d]));
  const versions = new Map();
  for (const [id, doc] of specs) versions.set(id, specVersion(doc));
  const manual = new Map();
  for (const link of project.traceLinks ?? []) {
    if (!live(project, link) || !['basic', 'detail'].includes(link.column)) continue;
    if (!manual.has(link.targetId)) manual.set(link.targetId, []);
    manual.get(link.targetId).push(link.specId);
  }
  const tracked = (design) =>
    [...new Set([...(design.specIds ?? []), ...(manual.get(design.id) ?? [])])].filter((id) =>
      specs.has(id),
    );
  function check(design) {
    const saved = project.designChecks?.[design.id];
    const record = saved?.projectId === project.id ? saved.specs : null;
    const rows = tracked(design).map((id) => {
      const spec = specs.get(id);
      const version = versions.get(id);
      const known = typeof record?.[id]?.version === 'string' ? record[id] : null;
      const state = !known || !version ? 'unrecorded' : known.version === version ? 'ok' : 'stale';
      const changed = !!version && !!hasRevision(project, spec);
      return {
        id,
        title: spec.title,
        state,
        version,
        checkedAt: known?.confirmedAt ?? null,
        changed,
        // 差分で示せるのは直前の版だけ。確認した版がそれより前なら、差分に出ない変更がある。
        missed:
          state === 'stale' &&
          (!changed || specVersion(project.specRevisions[id]) !== known.version),
      };
    });
    const state =
      ['stale', 'unrecorded'].find((s) => rows.some((row) => row.state === s)) ??
      (rows.length ? 'ok' : 'none');
    return { state, specs: rows };
  }
  return { documents, versions, tracked, check };
}

const designVersion = (design) => digest(JSON.stringify(design.content ?? null));

// 画面用に、仕様書ごとの前回の確認とこれまでの確認へ、日時と名前を付ける。
function withSignoffs(project, design, result, find, confirmed) {
  const saved = project.designChecks?.[design.id];
  const specs = Object.entries(saved?.projectId === project.id ? (saved.specs ?? {}) : {});
  const rows = history(project, 'designCheck', design.id, [], find);
  for (const [id, record] of specs) {
    if (!record) continue;
    const confirmedAt = typeof record.confirmedAt === 'string' ? record.confirmedAt : null;
    if (rows.some((row) => row.at === confirmedAt && row.specIds?.includes(id))) continue;
    // 名前の記録がない以前の確認。同じ時にまとめて確認した仕様書は1件にする。
    const same = rows.find((row) => row.at === confirmedAt && !('name' in row));
    if (same) same.specIds.push(id);
    else rows.push({ at: confirmedAt, specIds: [id] });
  }
  rows.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const titles = new Map((project.documents ?? []).map((doc) => [doc.id, doc.title]));
  return {
    ...result,
    specs: result.specs.map((spec) => {
      const row = rows.find((r) => r.at === spec.checkedAt && r.specIds?.includes(spec.id));
      return {
        ...spec,
        ...(row && 'name' in row ? { checkedBy: row.name } : {}),
        ...(spec.state === 'stale' ? { confirmed: confirmed(spec.id, saved.specs[spec.id]) } : {}),
      };
    }),
    history: rows.map((row) => ({
      at: row.at,
      name: row.name,
      specs: (row.specIds ?? []).map((id) => titles.get(id) ?? '削除した仕様書'),
    })),
  };
}

// 確認した後に仕様が変わっていれば、確認した版の番号と、その本文が残っているかを付ける。
// findVersion は過去の版を照合値から探す。渡さなければ、本文は残っていないものとして扱う。
export function checkOverview(project, findVersion = () => undefined) {
  const { documents, versions, check } = designChecks(project);
  const find = index(project);
  const confirmed = (id, { version, confirmedAt }) => {
    const row = findVersion(id, version, confirmedAt);
    return { digest: version, no: row?.no ?? null, kept: typeof row?.body === 'string' };
  };
  return {
    specs: Object.fromEntries(versions),
    designs: Object.fromEntries(
      documents
        .filter((doc) => doc.type === 'DESIGN')
        .map((doc) => [
          doc.id,
          {
            version: designVersion(doc),
            ...withSignoffs(project, doc, check(doc), find, confirmed),
          },
        ]),
    ),
  };
}

// db は表示名を読むために受け取る。写しでの試算など、渡されなければ名前は残さない。
function write(project, designId, versions, db) {
  const saved = project.designChecks?.[designId];
  const specs = saved?.projectId === project.id ? { ...saved.specs } : {};
  const confirmedAt = new Date().toISOString();
  for (const [id, version] of Object.entries(versions)) specs[id] = { version, confirmedAt };
  (project.designChecks ??= {})[designId] = { projectId: project.id, specs };
  // 確認し直した後も、以前の確認に使った版を app/storage/versions.mjs が残せるよう、照合値も残す。
  const detail = { specIds: Object.keys(versions), versions: { ...versions } };
  if (db) sign(db, project, 'designCheck', designId, detail, confirmedAt);
}

// 新しく対応付けた仕様書だけ、利用者に見えていた版が今も同じなら記録する。
// 外した対応の記録も残し、付け直しただけで要再確認が消えないようにする。
export function recordNew(project, design, before, shown, db) {
  const { versions, tracked } = designChecks(project);
  const saved = project.designChecks?.[design.id];
  const added = tracked(design).filter(
    (id) =>
      !before.includes(id) &&
      versions.get(id) &&
      shown?.[id] === versions.get(id) &&
      !(saved?.projectId === project.id && saved.specs?.[id]),
  );
  if (added.length)
    write(project, design.id, Object.fromEntries(added.map((id) => [id, versions.get(id)])), db);
}

export function confirmSpecs(project, { id, version, specs }, db) {
  const { documents, versions, tracked } = designChecks(project);
  const design = documents.find((doc) => doc.id === id && doc.type === 'DESIGN');
  if (!design) throw new Error('確認する設計書が見つかりません。');
  const ids = tracked(design);
  if (!ids.length) throw new Error('対応する仕様書がありません。出典で仕様書を選んでください。');
  if (ids.some((key) => !versions.get(key)))
    throw new Error('仕様書の本文がありません。先に仕様書の本文を保存してください。');
  if (
    version !== designVersion(design) ||
    !specs ||
    Object.keys(specs).length !== ids.length ||
    ids.some((key) => specs[key] !== versions.get(key))
  )
    throw new Error(
      '表示した後に仕様書または設計書が変わりました。再読み込みして内容を見直してください。',
    );
  write(project, id, specs, db);
}
