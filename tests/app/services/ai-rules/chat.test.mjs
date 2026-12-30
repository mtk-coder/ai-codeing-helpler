import test from 'node:test';
import assert from 'node:assert/strict';
import { finishChat, publicComparison } from '../../../../app/services/ai-rules/chat.mjs';

test('比較結果と照合値が一致しない履歴では判断も根拠も公開しない', () => {
  const row = {
    comparison: { status: 'clear' },
    snapshot: { evidence: [] },
    binding: 'old',
    comparisonHash: 'different',
  };
  assert.deepEqual(publicComparison(row), {});
});

test('比較の通信失敗は記録し、不明な応答状態は無効扱いにする', () => {
  for (const [status, expected] of [
    ['unknown', 'unknown'],
    ['failed', 'failed'],
    ['other', 'invalid'],
  ]) {
    const row = { resultId: 'r', chatStage: 'compare', status: 'pending' };
    assert.deepEqual(finishChat({}, {}, row, { status, text: 'raw' }), {
      resultId: 'r',
      status: expected,
    });
    assert.equal(row.status, expected);
    assert.ok(row.finishedAt);
    assert.equal(row.text, undefined);
  }
});
