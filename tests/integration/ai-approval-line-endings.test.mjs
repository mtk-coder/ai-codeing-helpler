import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { matrix } from '../../app/services/review/traceability.mjs';
import { prepare, to, verifyKept } from '../helpers/ai-approval.mjs';
import { git } from '../helpers/review.mjs';

const implementation = (f) =>
  matrix(f.app.project()).rows.find((r) => r.id === 'SPEC-a').cells.implementation.state;

for (const [name, disk, autocrlf = true] of [
  ['CRLF のファイル', '\r\n'],
  ['承認で CRLF に書き換わる LF のファイル', '\n'],
  ['承認で LF に書き換わる CRLF のファイル', '\r\n', 'input'],
])
  test('Git が改行を変換する案件の' + name + 'でも、部分承認を重ねて結果を維持する', async (t) => {
    const f = await prepare(t, { autocrlf, disk });
    await f.record();
    for (let i = 1; i <= 3; i++) {
      const { status, body } = await f.approve();
      assert.equal(status, 200, i + ' ' + JSON.stringify(body));
      verifyKept(f, '承認' + i);
    }
    const file = join(f.app.root, 'note.txt');
    const text = readFileSync(file, 'utf8');
    assert.equal(text.replaceAll('\r\n', '\n'), to);
    // 承認後に外で書き換えた内容は、改行の違いとみなさない。
    writeFileSync(file, text.replace('middle', 'outside'));
    git(f.app.root, 'add', 'note.txt');
    assert.equal(implementation(f), '古い結果');
  });

test('改行だけを変える変更案を承認した後に元へ戻すと、対応表を古い結果にする', async (t) => {
  const before = 'one\ntwo\nthree\n';
  const after = before.replaceAll('\n', '\r\n');
  const f = await prepare(t, { before, after, reasons: ['改行'] });
  const { status, body } = await f.approve();
  assert.equal(status, 200, JSON.stringify(body));
  const file = join(f.app.root, 'note.txt');
  assert.equal(readFileSync(file, 'utf8'), after);
  assert.equal(implementation(f), '反映済み');
  writeFileSync(file, before);
  git(f.app.root, 'add', 'note.txt');
  assert.equal(implementation(f), '古い結果');
});
