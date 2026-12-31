import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { explain, measured, reasons, referenced } from '../../../app/core/secret-reasons.mjs';

test('通過の理由は、利用者向けの文書の一覧と一致する', () => {
  const text = readFileSync(
    new URL('../../../docs/features/implementation-chat.md', import.meta.url),
    'utf8',
  );
  const table = text.slice(text.indexOf('| 通過の理由 |')).split(/\r?\n\r?\n/)[0];
  const listed = table
    .split(/\r?\n/)
    .slice(2)
    .map((row) => row.split('|')[1].trim());
  assert.deepEqual(listed, Object.values(reasons));
});

test('値の位置にある1語は、型・状態・方式名のほかは説明できない', () => {
  for (const value of ['kxvqmzpt', 'window', 'admin', '12345678', 'correct-horse', 'пароль'])
    assert.equal(explain(value, { direct: true }), undefined, value);
  for (const [value, reason] of [
    ['string', 'term'],
    ['bcrypt', 'term'],
    ['********', 'mask'],
    ['${NAME}', 'mask'],
    ['<your key>', 'mask'],
    ['src/auth/token.ts', 'key'],
    ['必須', 'prose'],
  ])
    assert.equal(explain(value, { direct: true }), reason, value);
});

test('数字は、長さや期限の欄か単位がある場合だけ説明できる', () => {
  assert.equal(explain('3600', { label: 'TOKEN_TTL' }), 'measure');
  assert.equal(explain('3600', { after: ' 秒' }), 'measure');
  assert.equal(explain('3600', { label: 'password' }), undefined);
  assert.ok(measured('maxAge'));
  // admin の中の min など、語の一部には当てない。
  assert.ok(!measured('admin'));
});

test('引用符のない右辺は、参照と分かる形だけを変数とみなす', () => {
  for (const text of ['getToken();', 'process.env.API_KEY', 'user.password,', 'accessToken;'])
    assert.ok(referenced(text, { key: 'token', spaced: true }), text);
  for (const text of ['config.horse', 'MySecretPassword;', 'correcthorse;'])
    assert.ok(!referenced(text, { key: 'password', declared: true, spaced: true }), text);
});
