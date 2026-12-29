import { test } from 'node:test';
import assert from 'node:assert/strict';
import { excel } from '../../helpers/workbook.mjs';
import { workbook } from '../../../app/server/workbook.mjs';
test('シート順、共有文字列、空列を保持し、外部参照と数式を実行しない', async () => {
  assert.deepEqual(await workbook(await excel()), [
    { name: '表紙', rows: [['表題 東京 ']] },
    { name: '明細', rows: [['確認 東京 ', '', '[数式]']] },
  ]);
});
test('破損、DTD、疎な巨大表、展開量・部品数の超過を拒否', async () => {
  await assert.rejects(workbook(Buffer.from('broken')));
  for (const xml of [
    '<!DOCTYPE worksheet><worksheet/>',
    '<worksheet><row r="999999"/></worksheet>',
    '<worksheet><row><c r="XFD1"/></row></worksheet>',
  ])
    await assert.rejects(workbook(await excel({ 'xl/worksheets/a.xml': xml })));
  await assert.rejects(workbook(await excel({ large: Buffer.alloc(64 * 1024 * 1024) })), /64 MiB/);
  await assert.rejects(
    workbook(
      await excel(Object.fromEntries(Array.from({ length: 1024 }, (_, i) => ['a' + i, '']))),
    ),
    /1024/,
  );
});
