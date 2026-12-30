import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectReply } from '../../../app/core/chat-response.mjs';

test('相談は自由文、実装は検証失敗の理由と安全な本文だけを返す', () => {
  const text = '読み取れました。<img>';
  assert.deepEqual(inspectReply(text, 'consult'), { answer: text });
  assert.deepEqual(inspectReply(text, 'compare'), { failure: 'format', unverified: text });
  for (const stage of ['consult', 'compare', 'generate']) {
    assert.deepEqual(inspectReply(' ', 'consult'), { failure: 'empty' });
    assert.equal(inspectReply('{}', stage).failure, 'fields');
    for (const hidden of [
      'Bearer abc',
      'token=abc',
      'sk-123456789',
      '[DEBUG] internal',
      'Traceback: stack',
      '{"answer":"password=hidden"}',
      '\u0000',
      'x'.repeat(131073),
    ])
      assert.deepEqual(inspectReply(hidden, stage), { failure: 'hidden' });
  }
  assert.equal(
    inspectReply('{"status":"clear","findings":[],"candidates":[]}', 'compare').failure,
    'evidence',
  );
  assert.equal(
    inspectReply('{"candidateId":"C1","patch":"diff","blocks":[]}', 'generate').failure,
    'patch',
  );
});
