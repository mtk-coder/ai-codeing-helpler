import { digest } from '../../core/patch.mjs';

// 通常のテキスト編集だけを hunk に分ける。追加・削除・改名・モード変更はファイル単位で扱う。
function groups(patch) {
  const files = patch.split(/(?=^diff --git )/m);
  if (!files[0].startsWith('diff --git ')) return [{ header: '', parts: [patch] }];
  return files.map((file) => {
    const [header, ...parts] = file.split(/(?=^@@ -)/m);
    if (
      !/^diff --git [^\n]+\n(?:index [0-9a-f]+\.\.[0-9a-f]+(?: 100[0-7]{3})?\n)?--- (?!\/dev\/null)[^\n]+\n\+\+\+ (?!\/dev\/null)[^\n]+\n$/.test(
        header,
      ) ||
      !parts.length
    )
      return { header: '', parts: [file] };
    return { header, parts };
  });
}
const range = /^@@ -(\d+)(,\d+)? \+(\d+)(,\d+)? @@/;

export function describe(patch, reasons) {
  const blocks = groups(patch).flatMap(({ header, parts }) =>
    parts.map((part) => ({
      id: digest(header + part),
      file: (header || part).split('\n', 1)[0],
      range: part.match(range)?.[0] ?? 'ファイル全体',
    })),
  );
  if (
    !Array.isArray(reasons) ||
    reasons.length !== blocks.length ||
    reasons.some((r) => typeof r !== 'string' || !r.trim() || r.length > 1200)
  )
    throw new Error('ブロックごとに変更内容と理由を指定してください。必要件数 ' + blocks.length);
  return blocks.map((block, i) => ({ ...block, reason: reasons[i] }));
}

export function partition(patch, blocks, ids) {
  const selected = new Set(ids);
  if (
    !Array.isArray(ids) ||
    !selected.size ||
    selected.size !== ids.length ||
    new Set(blocks.map((b) => b.id)).size !== blocks.length ||
    !ids.every((id) => blocks.some((b) => b.id === id))
  )
    throw new Error('承認ブロックが不正です。');
  let accepted = '',
    pending = '',
    i = 0;
  const reasons = [];
  for (const { header, parts } of groups(patch)) {
    let yes = '',
      no = '',
      shift = 0,
      deferred = 0;
    for (const part of parts) {
      const block = blocks[i++];
      if (block?.id !== digest(header + part)) throw new Error('ブロックが変更済みです。');
      const take = selected.has(block.id);
      const adjusted = part.replace(range, (all, a, b = '', c, d = '') => {
        // 選択分の出力行から保留分の増減を除き、残りの入力行には適用分の増減を加える。
        const line = take
          ? '@@ -' + a + b + ' +' + (Number(c) - deferred) + d + ' @@'
          : '@@ -' + (Number(a) + shift) + b + ' +' + c + d + ' @@';
        const delta = Number(d.slice(1) || 1) - Number(b.slice(1) || 1);
        if (take) shift += delta;
        else deferred += delta;
        return line;
      });
      if (take) yes += adjusted;
      else {
        no += adjusted;
        reasons.push(block.reason);
      }
    }
    const prefix = yes && no ? header.replace(/^index .*\n/m, '') : header;
    if (yes) accepted += prefix + yes;
    if (no) pending += prefix + no;
  }
  if (i !== blocks.length) throw new Error('ブロックが変更済みです。');
  return { accepted, pending, reasons };
}
