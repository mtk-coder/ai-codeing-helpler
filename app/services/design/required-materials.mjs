import { randomUUID } from 'node:crypto';
import { digest } from '../../core/patch.mjs';
import { gather, isTitle, titleLimit } from './baselines.mjs';

// 工程ごとに必要な資料の名前と、割り当てた登録済みの資料。案件の requiredMaterials に置く。
// 資料・records には触れず、レビューやテストの結果を古くしない。足りなくても、判定と作業は止めない。
export const countLimit = 100;
// kind は、工程完了チェックに示す根拠の種類（tasks/phase-gate.mjs の evidenceKinds）。
export const requiredPhases = [
  { key: 'requirements', name: '要件定義', kind: 'requiredSpec' },
  { key: 'design', name: '設計', kind: 'requiredDesign' },
  { key: 'build', name: '製造', kind: 'requiredPlan' },
  { key: 'test', name: 'テスト', kind: 'requiredTest' },
];

const isRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
// 読めない記録も捨てずに残す。後のアプリが足した工程や欄を失わないため。
const saved = ({ requiredMaterials: rows }) => (rows === undefined ? [] : [rows].flat());
const readable = (row) =>
  isRecord(row) &&
  typeof row.id === 'string' &&
  typeof row.title === 'string' &&
  (row.documentId === null || typeof row.documentId === 'string') &&
  requiredPhases.some(({ key }) => key === row.phase);
const revisionOf = ({ id, phase, title, documentId }) =>
  digest(JSON.stringify([id, phase, title, documentId]));

function stateOf({ rows, gone }, { documentId }) {
  if (documentId === null) return ['不足', '割り当てなし'];
  const found = rows.get(documentId);
  if (!found)
    return gone(documentId)
      ? [
          '不足',
          '割り当てた資料が削除済み',
          '作り直した資料があれば、「直す」で選び直してください。',
        ]
      : ['未確認', '割り当てた資料を読めない'];
  if (found.body === null) return ['未確認', '割り当てた資料の本文を読めない'];
  return found.body.trim() ? ['確認済み', '登録済み'] : ['不足', '割り当てた資料の本文なし'];
}

// materials は、読み込み済みの資料。なければここで読む。
export function readRequired(project, materials) {
  const all = saved(project);
  const rows = all.filter(readable);
  // 一覧が空なら、資料を調べない。
  const found = rows.length ? (materials ?? gather(project)) : null;
  return {
    titleLimit,
    countLimit,
    phases: requiredPhases.map(({ key, name }) => ({ key, name })),
    unreadable: all.length - rows.length,
    rows: rows.map((row) => {
      const { id, phase, title, documentId } = row;
      const [state, reason, advice] = stateOf(found, row);
      return {
        ...{ id, phase, title, documentId, state, reason },
        ...(advice ? { advice } : {}),
        revision: revisionOf(row),
      };
    }),
  };
}

// 工程完了チェックに示す根拠。一覧が空の案件では何も返さない。
export function requiredEvidence(project) {
  const { rows, unreadable } = readRequired(project);
  const found = rows.map(({ id, phase, title, documentId, state, reason }) => ({
    kind: requiredPhases.find(({ key }) => key === phase).kind,
    state,
    reason: '必要な資料「' + title + '」：' + reason,
    ids: [id, documentId],
  }));
  // どの工程の資料か分からないため、先頭の工程に示す。
  if (unreadable)
    found.push({
      kind: requiredPhases[0].kind,
      state: '未確認',
      reason: '必要な資料の記録のうち' + unreadable + '件を読めない',
      ids: [],
    });
  return found;
}

function select(project, { id, revision }) {
  const row = saved(project).find((item) => readable(item) && item.id === id);
  if (!row)
    throw new Error('この資料は、別の画面で一覧から外されました。一覧を読み込み直してください。');
  if (revision !== revisionOf(row))
    throw new Error(
      '表示した後に、別の画面でこの資料が変わりました。一覧を読み込み直して、内容を確かめてください。',
    );
  return row;
}

// id がなければ足し、あれば直す。ほかの行は変えないため、別の画面が足した分を失わない。
export function saveRequired(project, { id, revision, phase, title, documentId }) {
  const rows = saved(project);
  const old = id === undefined ? null : select(project, { id, revision });
  if (!requiredPhases.some(({ key }) => key === phase)) throw new Error('工程を選んでください。');
  if (!isTitle(title))
    throw new Error('必要な資料の名前は' + titleLimit + '文字以内の1行で入力してください。');
  const name = title.trim();
  if (rows.some((row) => row !== old && readable(row) && row.phase === phase && row.title === name))
    throw new Error('この工程には、同じ名前の必要な資料がすでにあります。');
  // 割り当てた資料が削除されていても、名前や工程だけを直せるようにする。
  if (
    documentId !== null &&
    (typeof documentId !== 'string' ||
      (documentId !== old?.documentId &&
        !gather(project).shown.some((row) => row.id === documentId)))
  )
    throw new Error('割り当てる資料が見つかりません。一覧を読み込み直して、選び直してください。');
  if (!old && rows.length >= countLimit)
    throw new Error('必要な資料は' + countLimit + '件までです。');
  const next = { ...old, id: old?.id ?? 'NEED-' + randomUUID(), phase, title: name, documentId };
  project.requiredMaterials = old ? rows.map((row) => (row === old ? next : row)) : [...rows, next];
  return next;
}

export function removeRequired(project, input) {
  const old = select(project, input);
  project.requiredMaterials = saved(project).filter((row) => row !== old);
  return old;
}
