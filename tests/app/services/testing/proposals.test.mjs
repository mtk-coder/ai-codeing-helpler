import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateTestCases, selectProposals } from '../../../../app/services/testing/proposals.mjs';

function propose(content) {
  const documents = [
    { type: 'SPEC', id: 'SPEC-a', content },
    {
      type: 'DESIGN',
      id: 'DESIGN-a',
      content: '前提条件：初期状態\n手順：保存\n正常系：保存済み\n異常系：エラー\n境界値：保存済み',
    },
  ];
  return generateTestCases(
    { id: 'A', documents, records: [] },
    { designId: 'DESIGN-a', kind: 'integration' },
    ['SPEC-a'],
    [{ id: 'item', text: '数量' }],
  );
}

test('上下限とその外側を展開し、明示確認と一意な選択を要求する', () => {
  const rows = propose('整数範囲：-3〜5');
  assert.deepEqual(
    rows.map((r) => r.input),
    [1, 6, -4, -3, 5],
  );
  assert.ok(rows.every((r) => !r.proposal.incomplete && r.kind === 'integration'));
  const selected = [rows[1].proposal.key];
  assert.throws(() => selectProposals(rows, { selected }), /確認/);
  assert.throws(() => selectProposals(rows, { confirmed: true, selected: [] }), /選択/);
  assert.throws(
    () => selectProposals(rows, { confirmed: true, selected: [...selected, ...selected] }),
    /選択/,
  );
  assert.throws(
    () => selectProposals(propose('整数範囲：0〜5'), { confirmed: true, selected }),
    /変更/,
  );
  assert.deepEqual(selectProposals(rows, { confirmed: true, selected }), [rows[1]]);
});

test('自由記述と矛盾・範囲外の整数は未確認にする', () => {
  for (const text of ['入力を保存', '整数範囲：8〜3', '整数範囲：0〜9007199254740991']) {
    const rows = propose(text + '\n正常系：別の結果');
    assert.deepEqual(
      rows.map((r) => r.proposal.category),
      ['正常系', '異常系', '境界値'],
    );
    assert.equal(rows[0].expected, '未確認');
    assert.ok(rows.every((r) => r.proposal.incomplete && r.input === '未確認'));
  }
});

test('文字列入力を明記した仕様からも候補を作る', () => {
  const rows = propose('正常系入力：有効な名前\n異常系入力：空白のみ\n境界値入力：最大長');
  assert.deepEqual(
    rows.map((r) => r.input),
    ['有効な名前', '空白のみ', '最大長'],
  );
  assert.ok(rows.every((r) => !r.proposal.incomplete));
});
