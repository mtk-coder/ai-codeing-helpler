import { digest } from './patch.mjs';

const isRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isDigest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const list = (value) => (Array.isArray(value) ? value : []);

// 変更要求の記録が指す、仕様書の版（資料の ID と本文の照合値の組）。採否を決めた時の版と、
// 直す前・直した後の版。
export const requestVersions = (row) => [
  ...list(row?.history).flatMap((entry) =>
    list(entry?.specs).map((spec) => [spec?.id, spec?.version]),
  ),
  ...list(row?.edits).flatMap((edit) => [
    [edit?.specId, edit?.before],
    [edit?.specId, edit?.after],
  ]),
];
// used と合わなければ、一部が欠けたか変わっている。どの版が失われたかは分からないため、
// 読み手は、その記録が使う版が分からないものとして扱う。
export const usedDigest = (row) => digest(JSON.stringify(requestVersions(row)));
export const soundRequest = (row) =>
  isRecord(row) &&
  Array.isArray(row.history) &&
  Array.isArray(row.edits) &&
  row.history.every((entry) => Array.isArray(entry?.specs)) &&
  requestVersions(row).every(([id, version]) => typeof id === 'string' && isDigest(version)) &&
  row.used === usedDigest(row);
// 欄が配列でなくても、読めない記録として残す。
export const savedRequests = ({ changeRequests: rows }) =>
  rows === undefined ? [] : Array.isArray(rows) ? rows : [rows];
// 使う版を読めない記録の件数。1件でもあれば、その案件の古い版を自動で消さない。
export const unsoundRequests = (value = []) =>
  Array.isArray(value) ? value.filter((row) => !soundRequest(row)).length : 1;

// 仕様書が from から to の版へ変わった理由になる変更要求。since より後に残したものを順にたどる。
// rest は、変更要求に残していない変更がほかにあること、unclear は、読めない記録があること。
// 変更要求を使っていない案件では null を返し、何も示さない。
export function reasonsFor(project, { specId, from, to, since = '' }) {
  const saved = savedRequests(project);
  if (!saved.length) return null;
  const rows = saved.filter(soundRequest);
  const edits = rows
    .flatMap((row) => row.edits.map((edit) => ({ row, edit })))
    .filter(({ edit }) => edit.specId === specId && edit.at > since)
    .sort((a, b) => (a.edit.at < b.edit.at ? -1 : a.edit.at > b.edit.at ? 1 : 0));
  let version = from;
  let rest = false;
  for (const { edit } of edits) {
    if (edit.before !== version) rest = true;
    version = edit.after;
  }
  const found = new Set(edits.map(({ row }) => row));
  return {
    requests: [...found].map(({ id, number, title }) => ({ id, number, title })),
    rest: rest || version !== to,
    unclear: rows.length < saved.length,
  };
}
