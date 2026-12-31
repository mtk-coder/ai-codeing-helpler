import test from 'node:test';
import assert from 'node:assert/strict';
import { hasCredentialValue } from '../../../app/core/secret-text.mjs';

const allowed = [
  'ログイン画面のパスワード検証の抜けを直したい',
  '認証情報をログに出さない対策を追加してください。',
  'パスワード: 8文字以上で英数字を含む',
  'パスワードは bcrypt または argon2id でハッシュ化する',
  'パスワードはbcryptです。',
  'token expires after login. The password is required.',
  'JWT token の alg を HS256 に固定し、CVE-2026-12345 を確認する',
  'Cookie: HttpOnly; Secure; SameSite=Lax',
  'Authorization: Bearer <token>',
  'password: ********',
  'API_KEY=${API_KEY}',
  'const token = req.headers.authorization;',
  'const token = await issueToken(user);',
  'const password = req.body.password;',
  "const apiKey = process.env['API_KEY'];",
  'const secret = process.env.JWT_SECRET;',
  'secret = os.getenv("JWT_SECRET")',
  'if (password === confirmPassword) return hash(password);',
  'function login(user, password) {',
  'login({ password: password, token: accessToken });',
  'type Login = { password: string; token?: string };',
  "const passwordError = 'パスワードが違います';",
  "const cookieName = 'sid';",
  'max_tokens: 8192',
  'check(body.token === saved.token);',
  'password:\n  type: string',
  'const token =\n  issueToken(user);',
  '- name: DB_PASSWORD\n  value: ${DB_PASSWORD}',
  '<label for="password">Password</label>',
  'tokens.filter((token) => token.id)',
  "headers: { Authorization: 'Bearer ' + token }",
  'Authorization: `Bearer ${token}`',
  '<input type="password" name="password">',
  '{"password":"","token":null}',
  '{"reason":"パスワードの検証を追加","impact":"保存"}',
  JSON.stringify({ patch: '-const token = decode(raw);\n+const token = verify(raw, key);\n' }),
];
const rejected = [
  'password=hidden',
  'password = hidden;',
  'password: hidden',
  'パスワード: hidden',
  'パスワード：「hidden」です',
  'パスワードは hidden です',
  'パスワードはhunter2です。',
  'パスワードを hunter2 から変更して',
  'パスワードは 12345678 です',
  'password is hunter2',
  'the password is hidden.',
  'password hunter2',
  'login --password hidden',
  'password:\n  hunter2',
  'DB_PASSWORD=hunter2',
  'Server=db;Password=hidden;User=app',
  'api_key: abcdef',
  'token=abc',
  'https://example.test/?token=abc',
  "const password = 'hidden';",
  "const PASSWORD_HASH = 'abc123def';",
  "const tokenName = 'hunter2abc';",
  "if (password === 'hidden') allow();",
  "'password' => 'hidden'",
  "const secret = process.env.JWT_SECRET || 'hidden';",
  'secret = os.getenv("JWT_SECRET", "hidden")',
  "const token = decode('abc123def');",
  'password=abc.def',
  'password: $2b$10$abcdefghij',
  'Authorization: Basic dXNlcjpwYXNz',
  'Cookie: sid=abc',
  '{"password":"hidden"}',
  JSON.stringify({ answer: '{"password":"hidden"}' }),
  JSON.stringify({ patch: "+const password = 'hidden';\n" }),
  '<input type="password" value="hidden">',
  '秘密鍵: abcdef',
  '認証情報=hidden',
  'credentials: admin/hunter2',
  'if (password == hunter2)',
  "['password' => hunter2]",
  'password,hunter2',
  '| password | hunter2 |',
  'password: 123',
  'password:\n  hidden',
  "const password =\n  'hidden';",
  '- name: DB_PASSWORD\n  value: hidden',
  '{"name":"DB_PASSWORD","value":"hidden"}',
  '<password>hidden</password>',
  'https://example.test/?password%3Dhidden',
];

for (const text of allowed)
  test('認証に関する語だけなら許可　' + text.slice(0, 40), () =>
    assert.equal(hasCredentialValue(text), false));
for (const text of rejected)
  test('認証に関する語に続く値を検出　' + text.slice(0, 40), () =>
    assert.equal(hasCredentialValue(text), true));

test('回答の検査ではトークンなどの日本語表記に続く値も検出する', () => {
  assert.equal(hasCredentialValue('トークンの期限を確認する', true), false);
  assert.equal(hasCredentialValue('トークン: abcdef', true), true);
  assert.equal(hasCredentialValue('暗証番号は 123456 です', true), true);
});

test('大きな入力でも検査を終える', () => {
  const start = Date.now();
  hasCredentialValue('password '.repeat(14000));
  hasCredentialValue('password' + ' '.repeat(128 * 1024));
  hasCredentialValue('token' + '"'.repeat(128 * 1024));
  hasCredentialValue('token = "' + 'a!'.repeat(64 * 1024));
  hasCredentialValue('token,'.repeat(20000));
  hasCredentialValue('token: | a_-'.repeat(10000));
  hasCredentialValue('トークン　\n'.repeat(20000));
  hasCredentialValue('login(' + '"a",'.repeat(30000));
  assert.ok(Date.now() - start < 5000);
});
