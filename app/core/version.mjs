import { digest } from './patch.mjs';

// 資料の「同じ版か」を決める計算。画面の確認と、残した版の照合で同じ値を使う。
// 改行コード、行末の空白、末尾の空行だけの違いは、変更として扱わない。
// 行頭の空白は Markdown の入れ子やコードを表すため、違いとして扱う。
export function comparable(text) {
  const lines = text.split(/\r\n?|\n/).map((line) => line.trimEnd());
  while (lines.length > 1 && !lines.at(-1)) lines.pop();
  return lines.join('\n');
}
export const textVersion = (text) => digest(comparable(text));

// 工程の判定が使う資料の版（資料の ID ごとの照合値）。materialsDigest と合わなければ、一部が
// 欠けたか変わっている。どの版が失われたかは分からないため、読み手は全体を読めないものとして扱う。
export const materialsDigest = (materials) => digest(JSON.stringify(materials));
export const soundMaterials = (row) =>
  !!row?.materials &&
  typeof row.materials === 'object' &&
  Object.values(row.materials).every((value) => /^[0-9a-f]{64}$/.test(value)) &&
  row.materialsDigest === materialsDigest(row.materials);
// 読めない判定の件数。1件でもあれば、その案件の古い版を自動で消さない。
export const unsoundDecisions = (value) =>
  Array.isArray(value) ? value.filter((row) => !soundMaterials(row)).length : 1;
