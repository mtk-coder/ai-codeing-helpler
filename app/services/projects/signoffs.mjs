import { digest } from '../../core/patch.mjs';

// 誰が、いつ確認や承認をしたかの記録。判定に使う本体（records、inspections、security、designChecks）には
// 足さず、案件の signoffs に分けて置く。本体に足すと、名前や日時だけでレビューやテストの結果が古くなる。
// name は操作した時点の表示名。未入力は null、記録がなければ欄を付けず「名前の記録なし」と区別する。
export const nameLimit = 50;
const unprintable = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const usable = (value) =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.trim().length <= nameLimit &&
  value.isWellFormed() &&
  !unprintable.test(value.trim());

// 表示名は全案件で共通。本人確認ではない自己申告のため、ほかの情報から補わない。
export const readName = (db) => (usable(db.displayName) ? db.displayName.trim() : null);

export function saveName(db, value) {
  if (typeof value === 'string' && !value.trim()) {
    delete db.displayName;
    return null;
  }
  if (!usable(value))
    throw new Error(
      '表示名は' +
        nameLimit +
        '文字以内の1行で入力してください。見えない文字や、家族などの一部の絵文字は使えません。',
    );
  return (db.displayName = value.trim());
}

export function sign(db, project, kind, targetId, detail = {}, at = new Date().toISOString()) {
  const row = { kind, targetId, ...detail, at, name: readName(db) };
  if (!Array.isArray(project.signoffs)) project.signoffs = [];
  project.signoffs.push(row);
  return row;
}

const valid = (row) =>
  typeof row?.at === 'string' && (row.name === null || typeof row.name === 'string');
const stamp = (row) => ({ at: row.at, name: row.name });
function detailed(row) {
  const view = { ...row };
  delete view.kind;
  delete view.targetId;
  return view;
}

// 一覧で記録ごとに全件を調べ直さないよう、対象ごとにまとめる。
export function index(project) {
  const rows = new Map();
  for (const row of Array.isArray(project.signoffs) ? project.signoffs : []) {
    if (!valid(row)) continue;
    const key = JSON.stringify([row.kind, row.targetId]);
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push(row);
  }
  return (kind, targetId) => rows.get(JSON.stringify([kind, targetId])) ?? [];
}

// 新しい順に返す。known は本体に残る日時で、対応する記録がなければ日時だけを示す。
export function history(project, kind, targetId, known = [], find = index(project)) {
  const rows = find(kind, targetId).map(detailed);
  for (const value of new Set(known)) {
    const at = typeof value === 'string' ? value : null;
    if (!rows.some((row) => row.at === at)) rows.push({ at });
  }
  return rows.reverse().sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
}

export const outcome = ({ status, location, reason }) =>
  digest(JSON.stringify([status, location, reason]));
export const checkSignoffs = {
  start: (db, project, run, at) => sign(db, project, 'inspectStart', run.id, {}, at),
  record(db, project, run, itemId, at) {
    const item = run.items.find((row) => row.id === itemId);
    const detail = { itemId, status: item.status, outcome: outcome(item) };
    return sign(db, project, 'inspect', run.id, detail, at);
  },
};

// 適合と不適合のどちらを後に判定したかを返す関数を作る。記録は判定した順に足すため、並びで比べる。
// 最後の判定の記録が今の内容と合わないか壊れている項目は、前後が分からないとして undefined を返す。
export function judgedOrder(project) {
  let last;
  function position(run, item) {
    if (!last) {
      last = new Map();
      for (const [no, row] of (Array.isArray(project.signoffs) ? project.signoffs : []).entries())
        if (row?.kind === 'inspect')
          last.set(JSON.stringify([row.targetId, row.itemId]), {
            no,
            outcome: valid(row) ? row.outcome : null,
          });
    }
    const row = last.get(JSON.stringify([run.id, item.id]));
    return row?.outcome === outcome(item) ? row.no : undefined;
  }
  return ([run, item], [otherRun, otherItem]) => {
    const a = position(run, item);
    const b = position(otherRun, otherItem);
    return a === undefined || b === undefined ? undefined : a - b;
  };
}

export function runSignoffs(find, run) {
  const [started] = find('inspectStart', run.id);
  const judged = find('inspect', run.id);
  const items = {};
  for (const item of run.items ?? []) {
    if (item.status === 'pending') continue;
    const last = judged.findLast((row) => row.itemId === item.id);
    items[item.id] = last?.outcome === outcome(item) ? stamp(last) : null;
  }
  return {
    started: started ? stamp(started) : null,
    items,
    history: judged
      .map(({ itemId, status, ...row }) => ({ ...stamp(row), itemId, status }))
      .reverse(),
  };
}

export function approvalSignoffs(find, change) {
  const signed = find('approve', change.id);
  return {
    approvals: (change.approvals ?? []).map(({ appliedAt }, i) => {
      const row = signed.find((r) => r.approval === i && r.at === appliedAt);
      return row ? stamp(row) : { at: appliedAt ?? null };
    }),
    rejections: find('reject', change.id).map(detailed).reverse(),
  };
}
