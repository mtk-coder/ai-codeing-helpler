import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { matrix } from '../../app/services/review/traceability.mjs';
import { prepare, to, verifyKept } from '../helpers/ai-approval.mjs';
import { git } from '../helpers/review.mjs';

for (const [name, disk] of [
  ['CRLF のファイル', '\r\n'],
  ['承認で CRLF に書き換わる LF のファイル', '\n'],
])
  test('Git が改行を変換する案件の' + name + 'でも、部分承認を重ねて結果を維持する', async (t) => {
    const f = await prepare(t, { autocrlf: true, disk });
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
    const { cells } = matrix(f.app.project()).rows.find((r) => r.id === 'SPEC-a');
    assert.equal(cells.implementation.state, '古い結果');
  });
