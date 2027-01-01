import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sequence, targets } from '../../../helpers/conflict-sequence.mjs';

const filled = (rows) => rows.some((row) => row.trim());
const unique = (list) => [...new Map(list.map((x) => [x.rows.join('\n'), x])).values()];

// 1か所の修正。追加・書き換え・空行・削除を、画面で使える入力の形で作る。
function changes(rows) {
  const made = [];
  rows.forEach((row, i) => {
    const put = (...next) => ({ rows: rows.toSpliced(i, 1, ...next), line: i, text: next.join('\n') });
    if (row) made.push(put('x'), put(row, ''), put('', row), put(row, 'x'));
    const near = i + 1 < rows.length ? i + 1 : i - 1;
    // 行だけを消す案は、隣の残る行も含めて置き換える。
    if (rows[near]) made.push({ rows: rows.toSpliced(i, 1), from: Math.min(i, near), to: Math.max(i, near), after: rows[near] });
  });
  return unique(made).filter((x) => filled(x.rows) && x.rows.join('\n') !== rows.join('\n'));
}
// 別の画面での変更。別の資料版への差し替えも含む。
function outsides(rows) {
  const made = [{ rows: ['別', '', ...rows] }, { rows: ['y', 'z'] }];
  for (let i = 0; i <= rows.length; i++) {
    for (const row of ['', 'y']) made.push({ rows: rows.toSpliced(i, 0, row) });
    if (i < rows.length) for (const next of [[], ['y'], ['']]) made.push({ rows: rows.toSpliced(i, 1, ...next) });
  }
  return unique(made).filter((x) => filled(x.rows) && x.rows.join('\n') !== rows.join('\n'));
}
function put(s, kind, change, before) {
  s.clear();
  if (change.after !== undefined && kind !== 'request' && kind !== 'viewpoint') {
    const offset = before.slice(0, change.from).reduce((n, row) => n + row.length + 1, 0);
    const found = before.slice(change.from, change.to + 1).join('\n');
    const answer = s.answer([{ start: offset, before: found, after: change.after }]);
    return answer.error ? answer : s.accept(answer.value);
  }
  const whole = kind === 'request' || kind === 'viewpoint';
  const proposal = s.plan(s.typed({ F1: whole ? { text: change.rows.join('\n') } : change }), 'F1');
  return proposal.error ? proposal : s.accept(proposal.value);
}
const trimmed = (kind, rows) => (kind === 'viewpoint' ? rows.join('\n').trim() : rows.join('\n')).split('\n');

// 見出しの下の空行、隣り合う行、同じ行、末尾の空行を含む短い文。
const originals = [['割', '', 'a', 'b', '', '送'], ['a', 'b', '', 'a'], ['a', '', '']];
const differs = (kind, rows) => (x) => trimmed(kind, x.rows).join('\n') !== trimmed(kind, rows).join('\n');

for (const kind of targets)
  test('反映、外からの変更、続けての修正の後に新しい順に戻しても、承認した箇所以外は変わらない（' + kind + '）', (t) => {
    const count = { cases: 0, back: 0, kept: 0 };
    const wrong = [];
    for (const original of originals)
      for (const one of changes(trimmed(kind, original)).filter(differs(kind, original))) {
        const middle = trimmed(kind, one.rows);
        for (const other of [null, ...outsides(middle)]) {
          const next = trimmed(kind, other?.rows ?? middle);
          for (const two of changes(next).filter(differs(kind, next))) {
            count.cases++;
            const s = sequence(kind, trimmed(kind, original).join('\n'), count.cases % 2 ? '\n' : '\r\n');
            const first = put(s, kind, one, trimmed(kind, original));
            // 資料は、反映した後に再照合してから次を直す。
            if (other) s.outside(next.join('\n'));
            else if (kind !== 'request') s.again();
            const second = put(s, kind, two, next);
            const note = (what) => wrong.push([what, original, one.rows, other?.rows, two.rows, s.now()]);
            if (first.error || second.error) note(String(first.error ?? second.error));
            else if (first.wrong || second.wrong || s.plain(s.now()) !== trimmed(kind, two.rows).join('\n')) note('反映');
            // 先の修正は、後の修正が残る間は戻さない。文が直後と同じときだけ戻せる。
            for (const entry of [s.log[0], ...s.log.toReversed()]) {
              if (entry.undone) continue;
              const result = s.back(entry);
              count[result.possible ? 'back' : 'kept']++;
              if (result.wrong || result.possible !== result.same) note('戻す');
            }
            if (!other && s.plain(s.now()) !== trimmed(kind, original).join('\n')) note('元の文');
          }
        }
      }
    t.diagnostic('総当たり ' + kind + ' ' + count.cases + '件、戻した ' + count.back + '回、戻さなかった ' + count.kept + '回');
    assert.deepEqual([wrong.length, wrong.slice(0, 2)], [0, []]);
  });

// 再現できるよう、種を決めた乱数で順番と内容を選ぶ。
function random(seed) {
  let n = seed;
  return (size) => {
    n = (n + 0x6d2b79f5) | 0;
    let x = Math.imul(n ^ (n >>> 15), 1 | n);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) % size;
  };
}
for (const kind of targets)
  test('操作を任意の順に重ねても、承認した箇所だけが変わり、戻した文は反映前と完全に一致する（' + kind + '）', (t) => {
    const count = { steps: 0, applied: 0, refused: 0, merged: 0, back: 0, kept: 0 };
    const wrong = [];
    for (let seed = 1; seed <= 1500; seed++) {
      const roll = random(seed);
      const any = (list) => list[roll(list.length)];
      const words = ['', '', 'a', 'b', 'c', '同じ'];
      const rows = trimmed(kind, ['頭', ...Array.from({ length: 2 + roll(6) }, () => any(words))]);
      const s = sequence(kind, rows.join('\n'), any(['\n', '\r\n']));
      const trail = [rows];
      const note = (what) => wrong.push([seed, what, trail]);
      const check = (result, name) => {
        if (result.error) count.refused++;
        else if (!result.skipped) count.applied++;
        if (result.wrong) note(name);
      };
      for (let step = 0; step < 9; step++) {
        count.steps++;
        const before = s.now();
        const lines = before.replaceAll('\r\n', '\n').split('\n');
        const choice = roll(10);
        const live = s.log.filter((entry) => !entry.undone);
        if (choice < 3) {
          const change = any(changes(lines));
          if (!change) continue;
          if (kind !== 'request') s.again();
          const result = put(s, kind, change, lines);
          check(result, '反映');
          if (!result.error && s.plain(s.now()) !== trimmed(kind, change.rows).join('\n')) note('入力と違う文');
          trail.push(['反映', change.rows]);
        } else if (choice === 3) {
          // 2か所以上の変更を一度に出し、すべてか一部だけを承認する。
          const twice = any(changes(any(changes(lines))?.rows ?? lines));
          if (!twice) continue;
          s.clear();
          s.again();
          if (kind !== 'request' && kind !== 'viewpoint') {
            const spots = lines.flatMap((row, i) => (row ? [{ start: lines.slice(0, i).join('\n').length + (i ? 1 : 0), before: row, after: row + any(['改', '\n追', '\n']) }] : []));
            const answer = s.answer(spots);
            check(answer.error ? answer : s.accept(answer.value, () => roll(2)), '一部の承認');
          } else {
            const proposal = s.plan(s.typed({ F1: { text: twice.rows.join('\n') } }), 'F1');
            const all = roll(2);
            const result = proposal.error ? proposal : s.accept(proposal.value, () => all || roll(2));
            check(result, '一部の承認');
            if (all && !result.error && s.plain(s.now()) !== trimmed(kind, twice.rows).join('\n')) note('入力と違う文');
          }
          trail.push(['一部', twice.rows]);
        } else if (choice === 4 && kind === 'request') {
          // 2件の入力を先に済ませ、1件目の反映の後に2件目を続ける。間に外からの変更をはさむこともある。
          const pair = [any(changes(lines)), any(changes(lines))];
          if (!pair[0]) continue;
          s.clear();
          const findings = s.typed({ F1: { text: pair[0].rows.join('\n') }, F2: { text: pair[1].rows.join('\n') } });
          const one = s.plan(findings, 'F1');
          check(one.error ? one : s.accept(one.value), '1件目');
          const kept = structuredClone(s.items());
          const other = roll(2) ? any(outsides(s.now().replaceAll('\r\n', '\n').split('\n'))) : null;
          if (other) s.outside(other.rows.join('\n'));
          const slot = kept.F2.slots.request;
          const current = s.now();
          trail.push(['2件', pair[0].rows, pair[1].rows, other?.rows]);
          if (!slot) continue;
          const again = s.typed({ F2: { text: slot.text } });
          s.items().F2 = kept.F2;
          const two = s.plan(again, 'F2');
          const result = two.error ? two : s.accept(two.value);
          check(result, '2件目');
          if (result.error) {
            if (s.now() !== current) note('断った後の文');
            continue;
          }
          count.merged++;
          // 外から変わった文には、古い入力を重ねない。重ねた文は、画面の欄に示した文と同じになる。
          if (slot.base !== current.replaceAll('\r\n', '\n') || s.plain(s.now()) !== slot.text) note('古い入力');
        } else if (choice < 7) {
          const other = any(outsides(lines));
          s.outside(other.rows.join('\n'));
          trail.push(['外', other.rows]);
        } else if (live.length) {
          // 多くは新しい順に、ときどき順番を変えて戻す。
          const entry = roll(4) ? live.at(-1) : any(live);
          const result = s.back(entry);
          trail.push(['戻す', s.log.indexOf(entry), result.possible]);
          count[result.possible ? 'back' : 'kept']++;
          if (result.wrong || result.possible !== result.same) note('戻す');
        }
      }
    }
    t.diagnostic('無作為 ' + kind + ' 1500通り、' + JSON.stringify(count));
    assert.ok(count.applied > 500 && count.back > 300 && count.kept > 300);
    assert.deepEqual([wrong.length, JSON.stringify(wrong.slice(0, 2))], [0, '[]']);
  });
