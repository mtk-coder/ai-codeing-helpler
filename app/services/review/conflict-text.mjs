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
function visible(hunks, a, b) {
  const blank = (rows) => !rows.some((row) => row.trim());
  const result = [];
  for (const hunk of hunks.map((h) => ({ ...h }))) {
    while (blank(a.slice(hunk.a0, hunk.a1)) || blank(b.slice(hunk.b0, hunk.b1))) {
      if (hunk.a0 > 0 && hunk.b0 > 0) {
        hunk.a0--;
        hunk.b0--;
      } else if (hunk.a1 < a.length && hunk.b1 < b.length) {
        hunk.a1++;
        hunk.b1++;
      } else break;
    }
    const last = result.at(-1);
    if (last && hunk.a0 < last.a1) {
      last.a1 = Math.max(last.a1, hunk.a1);
      last.b1 = Math.max(last.b1, hunk.b1);
    } else result.push(hunk);
  }
  return result;
}

// base をもとに直した text の変更だけを、今の content に重ねる。同じ行が別に変わっていれば null を返す。
export function rebase(base, text, content) {
  if (text === content) return content;
  const now = content.split('\n');
  const next = text.split('\n');
  const others = lineHunks(base, content);
  const same = (x) => (o) =>
    o.a0 === x.a0 &&
    o.a1 === x.a1 &&
    now.slice(o.b0, o.b1).join('\n') === next.slice(x.b0, x.b1).join('\n');
  // すでに同じ内容へ直っている行は、二重に加えない。
  const mine = lineHunks(base, text).filter((x) => !others.some(same(x)));
  const meets = (x, y) =>
    x.a0 < y.a1 && y.a0 < x.a1
      ? true
      : // 行の追加は幅がない。同じ位置への追加は、順番を決められない。
        (x.a0 === x.a1 || y.a0 === y.a1) && x.a0 <= y.a1 && y.a0 <= x.a1;
  if (mine.some((x) => others.some((y) => meets(x, y)))) return null;
  const merged = [];
  let position = 0;
  for (const hunk of mine) {
    const moved = others
      .filter((o) => o.a1 <= hunk.a0)
      .reduce((n, o) => n + (o.b1 - o.b0) - (o.a1 - o.a0), 0);
    merged.push(...now.slice(position, hunk.a0 + moved), ...next.slice(hunk.b0, hunk.b1));
    position = hunk.a1 + moved;
  }
  return [...merged, ...now.slice(position)].join('\n');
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
  return { lines: content.slice(from, end < 0 ? undefined : end), offset: start - from };
}
// 行の全文がちょうど1か所にあるときだけ、変更の位置を返す。
export function findBlock(content, { lines, offset }) {
  const whole = '\n' + content + '\n';
  const wanted = '\n' + lines + '\n';
  const at = whole.indexOf(wanted);
  return at >= 0 && whole.indexOf(wanted, at + 1) < 0 ? at + offset : -1;
}
