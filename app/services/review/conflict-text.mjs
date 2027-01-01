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
function meets(content, x, y) {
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

// 反映した結果が直した全文と一致する変更だけを返す。一致しない分け方は使わない。
export function checkedEdits(before, after, divide = lineEdits) {
  const edits = divide(before, after);
  return fits(before, edits) && replace(before, edits).content === after ? edits : null;
}

// 位置の決まった変更を、変わる行だけの範囲に直す。同じ行の中の変更は1つにまとめる。
function rowChanges(content, edits) {
  const spans = [];
  for (const edit of edits.toSorted((a, b) => a.start - b.start)) {
    const from = edit.start ? content.lastIndexOf('\n', edit.start - 1) + 1 : 0;
    const end = content.indexOf('\n', edit.start + edit.before.length);
    const to = end < 0 ? content.length : end;
    const last = spans.at(-1);
    if (last && from <= last.to) {
      last.to = Math.max(last.to, to);
      last.edits.push(edit);
    } else spans.push({ from, to, edits: [edit] });
  }
  return spans.flatMap(({ from, to, edits: inside }) => {
    const before = content.slice(from, to);
    const moved = inside.map((e) => ({ ...e, start: e.start - from }));
    const after = replace(before, moved).content;
    const row = lineAt(content, from) - 1;
    const rows = after.split('\n');
    return lineHunks(before, after).map((h) => ({
      from: row + h.a0,
      to: row + h.a1,
      rows: rows.slice(h.b0, h.b1),
    }));
  });
}

// base をもとに直した text の変更を、base へ別に反映した変更 others の上に重ねる。
// 反映した位置をそのまま使い、行の単位で組み立てる。重ねた文を1つに決められないときは null を返す。
export function rebase(base, text, others) {
  const key = (value) => JSON.stringify(value);
  const pick = ({ start, before, after }) => key([start, before, after]);
  const done = new Set(others.map(pick));
  const applied = rowChanges(base, others);
  const same = new Set(applied.map(key));
  // すでに反映した変更は、二重に加えない。
  const mine = rowChanges(
    base,
    lineEdits(base, text).filter((edit) => !done.has(pick(edit))),
  ).filter((change) => !same.has(key(change)));
  const rows = base.split('\n');
  const empty = (x) => x.from === x.to;
  const blocked = (x, y) => {
    if (x.from < y.to && y.from < x.to) return true;
    if (!empty(x) && !empty(y)) return false;
    // 行の間への追加が相手の端に接すると、順番を決められない。全文の末尾への追加だけは最後に置ける。
    if (empty(x) !== empty(y) && (empty(x) ? x : y).from === rows.length) return false;
    return x.from <= y.to && y.from <= x.to;
  };
  if (mine.some((x) => applied.some((y) => blocked(x, y)))) return null;
  const merged = [];
  let position = 0;
  for (const change of [...applied, ...mine].sort((x, y) => x.from - y.from || x.to - y.to)) {
    merged.push(...rows.slice(position, change.from), ...change.rows);
    position = change.to;
  }
  const result = [...merged, ...rows.slice(position)].join('\n');
  // 重ねると文がすべて消える入力は、どちらの意図とも言えない。
  return result.trim() ? result : null;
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
    const written = after.replaceAll('\n', style(begin, end));
    original += raw.slice(from, begin);
    Object.assign(changes.at(-1), {
      raw: { start: original.length, length: written.length, before: raw.slice(begin, end) },
    });
    original += written;
    position = start + before.length;
    from = end;
  }
  return {
    content: text + content.slice(position),
    raw: original + raw.slice(from),
    changes,
  };
}
