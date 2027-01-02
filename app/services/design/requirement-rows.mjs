import { comparable, textVersion } from '../../core/version.mjs';
import { sourceRows, undecided } from '../tasks/materials.mjs';

// 仕様書の行を、要件の文として読む。タスクの自動作成とは読み方を分ける。タスクは行頭の
// 「1.」などを空白がなくても外すため、「1.5秒」が「5秒」になる。要件では、値が欠けないことを
// 優先し、外した番号も marks に残す。

const numberColumn = /^(?:番号|No\.?|項番|連番|通番|#)$/i;
const idColumn = /^(?:ID|要件ID)$/i;
// 値の行のこともある見出し。候補に出し、初めはチェックしない。
const maybeColumn = /^(?:要件番号|機能ID|機能番号|要件|項目)$/i;
const fenceLine = /^(`{3,}|~{3,})[^`]*$/;
const ruler = /^[-| :]+$/;
const normal = (text) => text.normalize('NFKC');

// 番号のように見えるが、規格や方式の名前であるもの。
const standards =
  /^(?:UTF|SHA|MD|ISO|IEC|JIS|RFC|IEEE|AES|RSA|DES|HTTP|TLS|SSL|CP|WINDOWS|SHIFT|EUC|UTC|GMT|WCAG|ECMA|ES|USB|COVID)(?![A-Z])/i;
const codeHead =
  /^[[【(*]{0,3}((?:[A-Z]+[-_])*[A-Z]+[-_]?\d+(?:[-_.]\d+)*|要件[-ー]?\d+)[\])】*]{0,3}(?=[\s:、,/]|$)/i;
function codeOf(text) {
  const code = codeHead.exec(normal(text.slice(0, 80)))?.[1];
  if (!code || standards.test(code)) return null;
  // 「A4」「MP3」などと区別するため、区切りのない番号は3桁以上とする。
  return /[-_ー]|\d{3}|^要件/.test(code) ? code : null;
}
// 行頭の番号を除いた文。引き継ぎ先を探す手がかりだけに使い、変更の判定には使わない。
export function bodyOf(text) {
  const full = normal(text);
  const code = codeOf(text) && codeHead.exec(full)?.[0];
  return (
    code ? full.slice(code.length) : full.replace(/^(?:\d+(?:[.-]\d+)*[.)]?|\(\d+\))(?=\s)/, '')
  ).replace(/^[\s:、,/]+/, '');
}

const unquote = (cell) => /^"((?:[^"]|"")*)"$/.exec(cell)?.[1].replaceAll('""', '"') ?? cell;
// 空の欄も残す。詰めると、値が別の列へ移った変更を見落とす。
function cellsOf(raw, piped) {
  const cells = piped
    ? raw
        .trim()
        .replace(/^\||(?<!\\)\|$/g, '')
        .split(/(?<!\\)\|/)
    : Array.from(
        raw.replace(/[\r\n]+$/, '').matchAll(/("(?:[^"]|"")*"|[^\t]*)(?:\t|$)/g),
        ([, cell]) => cell,
      );
  const read = cells.map((cell) => (piped ? cell.trim() : unquote(cell.trim())));
  while (read.length && !read.at(-1)) read.pop();
  return read;
}

// 行番号の並び。1ずつ増えていれば、始まりの番号を from に残す。始まりが同じ連番どうしの違いは
// 行の挿入や移動によるずれとみなせる。乱れた並びの from は null で、ずれとはみなさない。
function sequence(value, before) {
  const number = Number(value);
  return { from: number === before?.last + 1 ? before.from : number, last: number, gap: false };
}
function extend(run, value) {
  const number = Number(value);
  if (number !== run.last + 1) run.from = null;
  run.last = number;
}

function* readRows(content) {
  const rows = [...sourceRows(content, Infinity)];
  const closing = rows.findLastIndex(({ raw }) => raw.includes('-->'));
  const isRuler = (row) =>
    !!row && /\|/.test(row.raw) && /-/.test(row.raw) && ruler.test(row.raw.trim());
  const lists = new Map();
  let fence = null,
    comment = false,
    block = null,
    table;
  for (const [i, { line, raw }] of rows.entries()) {
    let value = raw.trim();
    if (comment) {
      const end = value.indexOf('-->');
      if (end < 0) {
        if (value) yield { line, comment };
        continue;
      }
      comment = false;
      value = value.slice(end + 3).trim();
    }
    const mark = fenceLine.exec(value)?.[1];
    if (mark && (!fence || mark[0] === fence)) {
      fence = fence ? null : mark[0];
      block = null;
      continue;
    }
    if (fence) continue;
    if (value.startsWith('<!--')) {
      const end = value.indexOf('-->');
      // 閉じていないコメントは、残りの行を隠さないよう、この行だけを除く。
      comment = end < 0 && i < closing;
      value = end < 0 ? '' : value.slice(end + 3).trim();
      if (comment) yield { line, comment };
    }
    if (!value) {
      for (const run of lists.values()) run.gap = true;
      block = null;
      continue;
    }
    if (ruler.test(value)) continue;

    const headed = value.includes('|') && isRuler(rows[i + 1]);
    const piped = value.startsWith('|') || headed || (!!block?.piped && value.includes('|'));
    const tabbed = !piped && raw.includes('\t') && (value.includes('\t') || !!block);
    if (!piped && !tabbed) block = null;
    if (!block && !/^#\t/.test(value) && value.startsWith('#')) continue;

    const marks = [];
    let cells = [value];
    let hint = null;
    if (piped || tabbed) {
      cells = cellsOf(value === raw.trim() ? raw : value, piped);
      const margin = cells.findIndex((cell) => cell);
      if (margin < 0) continue;
      const first = normal(cells[margin]);
      const start = !block || headed || block.piped !== piped;
      if (start) block = { piped, margin: piped ? 0 : margin, number: -1, run: null };
      const named = cells.length > margin + 1;
      // 項目名が「ID」や「番号」の値の行を隠さない。見出しとみなすのは表の最初の行だけにし、
      // 途中の「No」などは候補に残して示す。
      const numbered = named && numberColumn.test(first) && (start || tabbed);
      if (numbered) {
        block.number = margin;
        block.run = null;
      }
      const known =
        numbered || (named && start && (idColumn.test(first) || maybeColumn.test(first)));
      if (known || (start && headed)) {
        const sure = start && !maybeColumn.test(first) && (numbered || idColumn.test(first));
        if (sure && !cells.slice(margin + 1).some((cell) => /\d/.test(normal(cell)))) continue;
        hint = '表の見出し';
      }
      let cut = Math.min(block.margin, margin);
      if (block.number >= 0 && !hint) {
        const cell = cells[block.number] ?? '';
        const number = /^(\d+)\.?$/.exec(normal(cell))?.[1];
        if (number && margin === block.number && cells.length > margin + 1) {
          if (block.run) extend(block.run, number);
          else table = block.run = sequence(number, table);
          marks.push({ value: cell, run: block.run });
          cells[block.number] = '';
        } else if (margin === block.number && /[\p{L}]/u.test(first) && !/\d/.test(first)) {
          // 番号の列に言葉だけがある行からは、別の表とみなす。見出しを引き継がない。
          block.number = -1;
        }
        // 番号の列そのものは、空でも文に含めない。
        if (cells[block.number] === '') cut = block.number + 1;
      }
      cells = cells.slice(cut);
    }

    const plain = !piped && !tabbed;
    if (plain && /\n|""/.test(value)) cells[0] = unquote(value);
    const indent = raw.length - raw.trimStart().length;
    let style = '';
    if (!marks.length && !hint) {
      if (plain) cells[0] = cells[0].replace(/^(?:[-*+][ \u3000]+|・\s*)(?=\S)/, '');
      const list = /^(\d+)([.)])(?:[ \u3000]+(?=\S)|$)/.exec(cells[0]);
      if (list && (list[0].length < cells[0].length || cells.length > 1)) {
        style = list[2];
        const key = indent + style;
        const old = lists.get(key);
        // 空行を挟んで1に戻れば、別のリストとみなす。
        const same = old && !old.closed && !(old.gap && Number(list[1]) === 1);
        const run = same ? old : sequence(list[1], old);
        if (same) extend(run, list[1]);
        run.gap = false;
        lists.set(key, run);
        marks.push({ value: list[1], run });
        cells[0] = cells[0].slice(list[0].length);
        if (!cells[0]) cells.shift();
      }
      if (plain) cells[0] = cells[0].replace(/^\[[ xX]\]\s*(?=\S)/, '');
    }
    for (const [key, run] of lists)
      if (parseInt(key) >= indent && key !== indent + style) run.closed = true;

    const text = comparable(cells.join(' / ').trim());
    if (!text) continue;
    if (/^!\[[^\]]*\]\([^)]*\)$/.test(text)) hint = '画像';
    if (/^\[[^\]]*\]\(#[^)]*\)$/.test(text)) hint = '目次のリンク';
    // 欄の区切りも照合に含める。1つの欄だけなら、文の照合値と同じになる。
    yield { line, text, key: textVersion(cells.join('\t')), hint, marks };
  }
}

// 同じ文が何行あっても1件とし、行番号と、外した番号を並べる。
export function readUnits(content) {
  const units = new Map();
  let commented = 0;
  for (const { line, text, key, hint, marks, comment } of readRows(content)) {
    if (comment) {
      commented++;
      continue;
    }
    const same = units.get(key);
    if (same) {
      same.lines.push(line);
      same.marks.push(...marks);
      same.hint &&= hint;
    } else
      units.set(key, {
        key,
        text,
        code: codeOf(text),
        lines: [line],
        marks: [...marks],
        hint,
        unclear: undecided(text),
      });
  }
  const list = [...units.values()];
  for (const unit of list)
    unit.marks = unit.marks.map(({ value, run }) => ({ value, from: run.from }));
  return { units: list, commented };
}

// 文が同じ行の番号の違い。なければ null。shift は、行の挿入や移動による連番のずれかどうか。
// 番号がない側は、1からの連番と同じ扱いにする。「-」を「1.」に直しただけでは確認を求めない。
export function compareMarks(saved, now) {
  const left = [...saved];
  const right = [];
  for (const mark of now) {
    const i = left.findIndex(({ value }) => value === mark.value);
    if (i < 0) right.push(mark);
    else left.splice(i, 1);
  }
  if (!left.length && !right.length) return null;
  const starts = new Set(
    [left, right].flatMap((rows) => (rows.length ? rows : [{ from: 1 }])).map(({ from }) => from),
  );
  return { shift: starts.size === 1 && !starts.has(null) };
}
