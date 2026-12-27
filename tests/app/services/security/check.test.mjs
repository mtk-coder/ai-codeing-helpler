import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectBlocks } from '../../../../app/services/security/check.mjs';

test('同じ行の2件目のログも確認する', () => {
  const code = 'console.log("ok"); logger.warn(request.headers.authorization);';
  assert.equal(inspectBlocks([{ ...block, code }], ['secretLog']).length, 1);
});

const block = {
  path: 'src/設定.js',
  startLine: 10,
  code: [
    '// removeUser()',
    'await updateSettings(user);',
    'logger.warn(',
    '  {apiKey: "synthetic-only"}',
    ');',
    'console.info("ok");',
  ].join('\r\n'),
};

test('選択した観点ごとにファイル・絶対行と固定理由だけを返す', () => {
  const both = inspectBlocks([block], ['permission', 'secretLog']);
  assert.deepEqual(
    both.map(({ path, line, item }) => [path, line, item]),
    [
      [block.path, 11, 'permission'],
      [block.path, 13, 'secretLog'],
    ],
  );
  for (const finding of both) {
    assert.ok(finding.reason);
    assert.deepEqual(inspectBlocks([block], [finding.item]), [finding]);
  }
  assert.ok(!JSON.stringify(both).includes('synthetic-only'));
});

test('別ブロックにログ呼び出し状態を引き継がない', () => {
  assert.deepEqual(
    inspectBlocks(
      [
        { ...block, code: 'logger.debug(' },
        { ...block, code: 'const token = 1; console.log("ok");' },
      ],
      ['secretLog'],
    ),
    [],
  );
});

test('不正な位置や空の検査、サイズ超過を拒否する', () => {
  for (const blocks of [
    [],
    [null],
    [{ ...block, path: '../x' }],
    [{ ...block, startLine: 0 }],
    [{ ...block, code: ' ' }],
    [{ ...block, code: 'あ'.repeat(180000) }],
  ]) {
    assert.throws(() => inspectBlocks(blocks, ['permission']), /指定|確認|分割/);
  }
});
