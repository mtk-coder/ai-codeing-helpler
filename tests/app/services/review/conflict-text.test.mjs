import { test } from 'node:test';
import assert from 'node:assert/strict';
import { block, findBlock, lineEdits, lineHunks, rebase, replace } from '../../../../app/services/review/conflict-text.mjs';

const lines = (...rows) => rows.join('\n');
const base = lines('一', '二', '三', '四');

test('別々の行の修正は重ね、同じ行の違う修正と順番を決められない追加は重ねない', () => {
  const merge = (text, content) => rebase(base, text, content);
  assert.equal(merge(lines('一', '二2', '三', '四'), lines('一', '二', '三3', '四')), lines('一', '二2', '三3', '四'));
  // 前の行数が変わっていても、位置を合わせる。
  assert.equal(merge(lines('一', '二', '三', '四4'), lines('零', '一', '三', '四')), lines('零', '一', '三', '四4'));
  assert.equal(merge(lines('一', '二2', '三', '四4'), lines('一', '二2', '三', '四')), lines('一', '二2', '三', '四4'));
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

test('記録した行の全文が1か所だけに残るときだけ位置を返す', () => {
  const found = block(base, 2, 1);
  assert.deepEqual(found, { lines: '二', offset: 0 });
  assert.equal(findBlock('前\n' + base, found), 4);
  assert.equal(findBlock(base + '\n二', found), -1);
  assert.equal(findBlock(base.replace('二', '二の後'), found), -1);
  assert.deepEqual(block('\n一', 0, 0), { lines: '', offset: 0 });
  assert.equal(findBlock('前\n一の二\n三', block('一の二\n三', 2, 1)), 4);
});
