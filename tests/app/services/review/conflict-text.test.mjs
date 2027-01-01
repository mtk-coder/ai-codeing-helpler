import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkedEdits, fits, lineEdits, lineHunks, rebase, replace } from '../../../../app/services/review/conflict-text.mjs';

const lines = (...rows) => rows.join('\n');
const base = lines('一', '二', '三', '四');

test('別々の行の修正は重ね、同じ行の違う修正と順番を決められない追加は重ねない', () => {
  const merge = (text, content) => rebase(base, text, lineEdits(base, content));
  assert.equal(merge(lines('一', '二2', '三', '四'), lines('一', '二', '三3', '四')), lines('一', '二2', '三3', '四'));
  // 前の行数が変わっていても、位置を合わせる。
  assert.equal(merge(lines('一', '二', '三', '四4'), lines('零', '一', '三', '四')), lines('零', '一', '三', '四4'));
  assert.equal(merge(lines('一', '二2', '三', '四4'), lines('一', '二2', '三', '四')), lines('一', '二2', '三', '四4'));
  assert.equal(rebase('', '一', [{ start: 0, before: '', after: '二' }]), null);
  // 末尾へ加えた理由の記録とも重ねる。
  const note = { start: base.length, before: '', after: '\n理由' };
  assert.equal(rebase(base, lines('一', '二', '三', '四4'), [note]), lines('一', '二', '三', '四4', '理由'));
  assert.equal(merge(lines('一', '二2', '三', '四'), lines('一', '二', '三', '四', '追記')), lines('一', '二2', '三', '四', '追記'));
  assert.equal(merge(lines('一', '二2', '三', '四'), lines('一', '二9', '三', '四')), null);
  assert.equal(merge(lines('一', '二', 'あ', '三', '四'), lines('一', '二', 'い', '三', '四')), null);
  assert.equal(merge(base, lines('一')), lines('一'));
  assert.equal(merge(lines('一'), lines('一')), lines('一'));
});

test('変わった行だけの変更に分け、反映すると直した全文になる', () => {
  const texts = [
    lines('一', '二2', '三', '四4'),
    lines('零', '一', '二', '三', '四'),
    lines('二', '三', '四'),
    lines('一', '二', '', '三', '四', ''),
    lines('零', '一', '追', '二', '三'),
    lines('別'),
  ];
  for (const text of texts) {
    const edits = lineEdits(base, text);
    // 変更前と変更後のどちらも、差分で見分けられる文を持つ。
    assert.ok(edits.every((e) => e.before.trim() && e.after.trim()));
    assert.equal(replace(base, edits).content, text);
  }
  assert.deepEqual(lineEdits(base, base), []);
  assert.equal(lineEdits(base, texts[0]).length, 2);
  const long = Array.from({ length: 1200 }, (_, i) => 'a' + i).join('\n');
  assert.equal(lineHunks(long, long.replaceAll('a', 'b') + '\n末尾').length, 1);
});

test('改行の形が混ざっていても、変えていない行の改行を変えない', () => {
  const raw = '一\r\n二\n三\r四\r\n';
  const edits = [
    { start: 2, before: '二', after: '二\n追' },
    { start: 6, before: '四', after: '五' },
  ];
  const result = replace(raw, edits);
  assert.equal(result.raw, '一\r\n二\n追\n三\r五\r\n');
  assert.equal(result.content, '一\n二\n追\n三\n五\n');
  for (const { start, after } of result.changes) assert.ok(result.content.startsWith(after, start));
  assert.equal(replace('一行', [{ start: 2, before: '', after: '\n次' }]).raw, '一行\n次');
});

test('同じ空行を含む2つの変更は重なりとし、文字のある行の隣どうしは重なりにしない', () => {
  const content = 'a\n\nb';
  const edit = (start, before) => ({ start, before, after: 'x' });
  // 端が接するだけでも、両方が2行目の空行を含む。
  assert.equal(fits(content, [edit(0, 'a\n'), edit(2, '\nb')]), false);
  assert.equal(fits(content, [edit(2, '\nb'), edit(0, 'a\n')]), false);
  assert.equal(fits(content, [edit(0, 'a'), edit(2, '\nb')]), true);
  assert.equal(fits('a\nb', [edit(0, 'a\n'), edit(2, 'b')]), true);
  assert.equal(fits(content, [edit(0, 'b')]), false);
});

test('分けた変更を反映した文が、入力した文と違えば使わない', () => {
  const after = lines('一', '二2', '三', '四');
  const right = { start: 2, before: '二', after: '二2' };
  assert.deepEqual(checkedEdits(base, after), [right]);
  for (const wrong of [[], [{ ...right, after: '二3' }], [{ ...right, start: 0 }], [right, right]])
    assert.equal(checkedEdits(base, after, () => wrong), null);
});

test('隣の行や段落の別々の修正は、続けて重ねられる', () => {
  const text = lines('一', '', '二', '', '三');
  const merge = (mine, done) => rebase(text, mine, lineEdits(text, done));
  assert.equal(merge(lines('一', '', '三'), lines('一2', '', '二', '', '三')), lines('一2', '', '三'));
  assert.equal(merge(lines('一2', '', '二', '', '三'), lines('一', '', '三')), lines('一2', '', '三'));
  // 重ねると文がすべて消える。
  assert.equal(rebase(lines('一', '二'), '二', lineEdits(lines('一', '二'), '一')), null);
  // 同じ間への追加は、どちらを先にするか決められない。
  assert.equal(merge(lines('一', 'あ', '', '二', '', '三'), lines('一', 'い', '', '二', '', '三')), null);
});

// 元の文は、空行・同じ行の繰り返し・末尾の改行を含む短い文のすべてから選ぶ。
const words = ['', 'a', 'b'];
const texts = (length) =>
  length ? texts(length - 1).flatMap((rows) => words.map((word) => [...rows, word])) : [[]];
const written = (rows) => rows.some((row) => row.trim());
const originals = [1, 2, 3, 4].flatMap(texts).filter(written);
// 3か所の編集は数が多いため、3行までのすべてと、空行や同じ行を含む5行の文で確かめる。
const short = [
  ...originals.filter((rows) => rows.length < 4),
  ['a', '', 'b', '', 'c'],
  ['', 'a', '', '', 'b'],
  ['a', 'a', '', 'a', ''],
  ['a', 'b', '', 'b', 'a'],
  ['a', '', '', 'b', ''],
];
// 1か所の編集。行の追加・書き換え・削除・入れ替えを、すべての位置で作る。
function* edited(rows) {
  const put = (at, count, ...added) => rows.toSpliced(at, count, ...added);
  for (let i = 0; i <= rows.length; i++) {
    for (const row of ['', 'a', 'x']) yield put(i, 0, row);
    if (i === rows.length) continue;
    for (const row of ['', 'a', 'x']) yield put(i, 1, row);
    yield put(i, 1);
    if (i + 1 < rows.length) yield put(i, 2, rows[i + 1], rows[i]);
  }
}
const endings = ['\n', '\r\n'];

test('変更を反映した文は、どの短い文のどの2か所の編集でも入力と一致する', (t) => {
  let pairs = 0;
  let wrong = 0;
  let broken = 0;
  for (const rows of originals) {
    const before = rows.join('\n');
    const seen = new Set();
    for (const once of edited(rows))
      for (const twice of [once, ...edited(once)]) if (written(twice)) seen.add(twice.join('\n'));
    for (const after of seen) {
      pairs++;
      const edits = lineEdits(before, after);
      if (!fits(before, edits) || replace(before, edits).content !== after) wrong++;
      for (const ending of endings) {
        const { raw } = replace(before.replaceAll('\n', ending), edits);
        if (raw !== after.replaceAll('\n', before.includes('\n') ? ending : '\n')) broken++;
      }
    }
  }
  t.diagnostic('総当たり 2か所までの編集 ' + pairs + '件、改行2種を含め ' + pairs * 3 + '件');
  assert.deepEqual([wrong, broken], [0, 0]);
});

test('3か所の編集でも、変更を反映した文は入力と一致する', (t) => {
  let pairs = 0;
  let wrong = 0;
  for (const rows of short) {
    const before = rows.join('\n');
    const seen = new Set([rows.join('\n')]);
    for (let i = 0; i < 3; i++)
      for (const text of [...seen]) for (const next of edited(text.split('\n'))) seen.add(next.join('\n'));
    for (const after of seen) {
      if (!after.trim()) continue;
      pairs++;
      const edits = lineEdits(before, after);
      if (!fits(before, edits) || replace(before, edits).content !== after) wrong++;
    }
  }
  t.diagnostic('総当たり 3か所までの編集 ' + pairs + '件');
  assert.equal(wrong, 0);
});

test('一部だけ承認しても、承認していない箇所は変わらず、残りを重ねると入力に一致する', (t) => {
  let cases = 0;
  let refused = 0;
  const wrong = { kept: 0, rest: 0 };
  for (const rows of originals) {
    const before = rows.join('\n');
    const seen = new Set([...edited(rows)].flatMap((once) => [...edited(once)]).filter(written).map((r) => r.join('\n')));
    for (const after of seen) {
      const edits = lineEdits(before, after);
      if (edits.length < 2) continue;
      for (let mask = 1; mask < 2 ** edits.length - 1; mask++) {
        cases++;
        const chosen = edits.filter((_, i) => mask & (1 << i));
        const { content } = replace(before, chosen);
        // 承認していない箇所を1つずつ、ずれた位置の元の文と比べる。
        for (const rest of edits.filter((e) => !chosen.includes(e))) {
          const moved = chosen
            .filter((e) => e.start < rest.start)
            .reduce((n, e) => n + e.after.length - e.before.length, 0);
          if (!content.startsWith(rest.before, rest.start + moved)) wrong.kept++;
        }
        const merged = rebase(before, after, chosen);
        if (merged === null) refused++;
        if (merged !== null && merged !== after) wrong.rest++;
      }
    }
  }
  t.diagnostic('総当たり 一部だけの承認 ' + cases + '件');
  assert.deepEqual([wrong, refused], [{ kept: 0, rest: 0 }, 0]);
});

test('2件の入力を重ねても、どちらも直していない行は数も順番も変わらない', (t) => {
  let cases = 0;
  let wrong = 0;
  const count = (rows, row) => rows.filter((r) => r === row).length;
  for (const rows of originals) {
    const all = [...new Set([...edited(rows)].filter(written).map((r) => r.join('\n')))];
    const before = rows.join('\n');
    for (const one of all)
      for (const two of all) {
        cases++;
        const merged = rebase(before, two, lineEdits(before, one));
        if (merged === null) continue;
        const sides = [one, two, merged].map((text) => text.split('\n'));
        // 2つの行がつながった、どちらの入力にもない行を作らない。
        if (!sides[2].every((row) => sides[0].includes(row) || sides[1].includes(row))) wrong++;
        const kept = words.filter((row) => sides.every((_, i) => i === 2 || count(sides[i], row) === count(rows, row)));
        const only = (list) => list.filter((row) => kept.includes(row)).join('\n');
        if (only(sides[0]) !== only(rows) || only(sides[1]) !== only(rows)) continue;
        if (only(sides[2]) !== only(rows)) wrong++;
      }
  }
  t.diagnostic('総当たり 2件の重ね合わせ ' + cases + '件');
  assert.equal(wrong, 0);
});
