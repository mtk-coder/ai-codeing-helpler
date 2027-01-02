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
