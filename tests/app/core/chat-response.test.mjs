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

test('セキュリティの説明は表示し、値・ログ・認証URL・利用者のパスは非表示にする', () => {
  for (const text of [
    'ログイン前に認証を確認し、error の詳細を利用者に見せないでください。',
    'トークンの期限を検証し、session を再発行します。安全だと保証はできませんが、確認範囲は次のとおりです。',
    'jwt.verify の stack や debug のログに秘密を残さないでください。',
    '参考 https://owasp.org/www-project-top-ten/',
    '| 項目 | 対策 |\n|----------------------------------------|---|',
    'error: 入力が不足した場合に表示する文言です。',
    'Error の詳細は記録し、画面には出しません。',
    '期限は 2026-01-01 です。INFO などの水準を使い分けます。',
  ]) {
    assert.deepEqual(inspectReply(text, 'consult'), { answer: text });
    assert.deepEqual(inspectReply(text, 'compare'), { failure: 'format', unverified: text });
  }
  for (const text of [
    'トークン: abcdef',
    'パスワードは hidden です',
    'INFO: connected',
    'at run (app.js:10:5)',
    '2026-01-01T00:00:00Z ERROR failed',
    'https://example.test/callback?code=abc',
    'C:\\Users\\sample\\a.txt',
    '/home/sample/a.txt',
    'session_id=abcdef12',
    'ERROR: db failed',
    'CRITICAL - disk full',
    'Exception in thread "main" java.lang.IllegalStateException',
    '説明\nCaused by: java.sql.SQLException: closed',
    '2026-01-01 00:00:00,123 - app - ERROR - x',
    '[2026-01-01 00:00:00] app.INFO started',
    '{"level":"error","msg":"x"}',
    '  File "/srv/app/x.py", line 3',
    '/root/.ssh/id_rsa',
    'a1'.repeat(16),
  ])
    assert.deepEqual(inspectReply(text, 'consult'), { failure: 'hidden' }, text);
});
