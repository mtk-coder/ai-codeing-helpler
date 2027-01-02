import { digest } from './patch.mjs';

const isRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isDigest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

// 基準の版が固定した資料（items）と、固定した時に文章へ直した記録（texts）の照合値。
// fixed と合わなければ、一部が欠けたか変わっている。どの版が失われたかは分からないため、
// 読み手は、その記録が使う版が分からないものとして扱う。
export const fixedDigest = ({ items, texts }) => digest(JSON.stringify([items, texts]));
export const soundBaseline = (row) =>
  isRecord(row) &&
  Array.isArray(row.items) &&
  row.items.every((item) => typeof item?.id === 'string' && isDigest(item.version)) &&
  isRecord(row.texts) &&
  Object.keys(row.texts).length > 0 &&
  Object.values(row.texts).every((text) => isDigest(text?.version)) &&
  row.fixed === fixedDigest(row);
