// 矛盾の修正で使う、文の差分と位置の計算。資料の種類や保存には関わらない。
export const plain = (value) => value.replace(/\r\n?/g, '\n');
export const lineAt = (content, position) => content.slice(0, position).split('\n').length;

// 行ごとの変更箇所。a は元の行、b は新しい行の範囲。
export function lineHunks(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const rows = a.length - head - tail;
  const columns = b.length - head - tail;
  if (!rows && !columns) return [];
  const whole = { a0: head, a1: head + rows, b0: head, b1: head + columns };
  // 長すぎる差分は細かく分けず、1か所の変更として扱う。
  if (!rows || !columns || rows * columns > 1_000_000) return [whole];
  const width = columns + 1;
  const common = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--)
    for (let j = columns - 1; j >= 0; j--)
      common[i * width + j] =
        a[head + i] === b[head + j]
          ? common[(i + 1) * width + j + 1] + 1
          : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
  const hunks = [];
  let hunk;
  for (let i = 0, j = 0; i < rows || j < columns;) {
    if (i < rows && j < columns && a[head + i] === b[head + j]) {
      hunk = undefined;
      i++;
      j++;
      continue;
    }
    if (!hunk) hunks.push((hunk = { a0: head + i, a1: head + i, b0: head + j, b1: head + j }));
    if (j >= columns || (i < rows && common[(i + 1) * width + j] >= common[i * width + j + 1])) i++;
    else j++;
    hunk.a1 = head + i;
    hunk.b1 = head + j;
  }
  // 行数が同じ変更は1行ずつに分け、隣り合う行の別々の修正を混ぜない。
  return hunks.flatMap((h) =>
    h.a1 - h.a0 === h.b1 - h.b0
      ? Array.from({ length: h.a1 - h.a0 }, (_, i) => ({
          a0: h.a0 + i,
          a1: h.a0 + i + 1,
          b0: h.b0 + i,
          b1: h.b0 + i + 1,
        }))
      : [h],
  );
}

// 空の変更は差分で見分けられないため、隣の変わらない行まで広げる。
// 隣が別の変更なら1件にまとめる。どちらの文でも、変更の両端は必ず同じ行の境目に置く。
function visible(hunks, a, b) {
  const blank = (rows) => !rows.some((row) => row.trim());
  const result = [];
  for (let i = 0; i < hunks.length; i++) {
    const hunk = { ...hunks[i] };
    while (blank(a.slice(hunk.a0, hunk.a1)) || blank(b.slice(hunk.b0, hunk.b1))) {
      const next = hunks[i + 1];
      if (hunk.a0 > 0 && result.at(-1)?.a1 === hunk.a0) {
        const { a0, b0 } = result.pop();
        Object.assign(hunk, { a0, b0 });
      } else if (hunk.a0 > 0) {
        hunk.a0--;
        hunk.b0--;
      } else if (next?.a0 === hunk.a1) {
        Object.assign(hunk, { a1: next.a1, b1: next.b1 });
        i++;
      } else if (hunk.a1 < a.length) {
        hunk.a1++;
        hunk.b1++;
      } else break;
    }
    result.push(hunk);
  }
  return result;
}

// 直した全文を、変わった行だけの変更に分ける。
export function lineEdits(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  const offset = (line) => a.slice(0, line).reduce((n, row) => n + row.length + 1, 0);
  return visible(lineHunks(before, after), a, b).map(({ a0, a1, b0, b1 }) => ({
    start: offset(a0),
    before: a.slice(a0, a1).join('\n'),
    after: b.slice(b0, b1).join('\n'),
  }));
}

// 2つの変更が同じ箇所に重なるか。空行は文字がないため、同じ空行を含む変更は端が接するだけになる。
export function meets(content, x, y) {
  const [first, next] = x.start <= y.start ? [x, y] : [y, x];
  const end = first.start + first.before.length;
  if (next.start < end && first.start < next.start + next.before.length) return true;
  const empty =
    (!end || content[end - 1] === '\n') && (end === content.length || content[end] === '\n');
  return Boolean(first.before && next.before) && end === next.start && empty;
}
// 変更前の文がその位置にあり、変更どうしが重ならないことを確かめる。
export const fits = (content, edits) =>
  edits.every(
    (e, i) =>
      content.startsWith(e.before, e.start) && edits.slice(i + 1).every((other) => !meets(content, e, other)),
  );

// base をもとに直した text の変更を、base へ別に反映した変更 others の上に重ねる。
// 行を見比べて位置を推測せず、反映した位置をそのまま使う。同じ箇所に重なるときは null を返す。
export function rebase(base, text, others) {
  const same = (x) => (o) => o.start === x.start && o.before === x.before && o.after === x.after;
  // すでに反映した変更は、二重に加えない。
  const mine = lineEdits(base, text).filter((edit) => !others.some(same(edit)));
  // 空の文への追加どうしは、順番を決められない。
  if (mine.some((edit) => others.some((other) => meets(base, edit, other) || !(edit.before || other.before))))
    return null;
  return replace(base, [...others, ...mine]).content;
}

// 変更を、改行をそろえた文と元の改行の文の両方へ同じように反映する。変更していない行の改行は変えない。
export function replace(raw, edits) {
  const breaks = [...raw.matchAll(/\r\n?|\n/g)];
  const pairs = breaks.filter((m) => m[0].length === 2);
  let seen = 0;
  const rawAt = (position) => {
    while (seen < pairs.length && pairs[seen].index - seen < position) seen++;
    return position + seen;
  };
  const style = (from, to) =>
    (breaks.find((m) => m.index >= from && m.index < to) ??
      breaks.find((m) => m.index >= from) ??
      breaks.at(-1))?.[0] ?? '\n';
  const content = plain(raw);
  const changes = [];
  let text = '';
  let original = '';
  let position = 0;
  let from = 0;
  for (const { start, before, after } of [...edits].sort((a, b) => a.start - b.start)) {
    text += content.slice(position, start);
    changes.push({ start: text.length, before, after });
    text += after;
    const begin = rawAt(start);
    const end = rawAt(start + before.length);
    original += raw.slice(from, begin) + after.replaceAll('\n', style(begin, end));
    position = start + before.length;
    from = end;
  }
  return {
    content: text + content.slice(position),
    raw: original + raw.slice(from),
    changes,
  };
}

// 変更を含む行の全文。後から別の変更が入っても、同じ行が残っているかを確かめるために記録する。
export function block(content, start, length) {
  const from = start ? content.lastIndexOf('\n', start - 1) + 1 : 0;
  const end = content.indexOf('\n', start + length);
  const found = { lines: content.slice(from, end < 0 ? undefined : end), offset: start - from };
  // はじめから同じ行が複数あると、後で1か所になっても元の行とは限らない。
  return findBlock(content, found) < 0 ? { ...found, repeated: true } : found;
}
// 行の全文がちょうど1か所にあるときだけ、変更の位置を返す。
export function findBlock(content, { lines, offset, repeated }) {
  if (repeated) return -1;
  const whole = '\n' + content + '\n';
  const wanted = '\n' + lines + '\n';
  const at = whole.indexOf(wanted);
  return at >= 0 && whole.indexOf(wanted, at + 1) < 0 ? at + offset : -1;
}
