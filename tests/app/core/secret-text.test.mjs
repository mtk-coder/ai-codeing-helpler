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
    assert.equal(hasCredentialValue(text), false),
  );
for (const text of rejected)
  test('認証に関する語に続く値を検出　' + text.slice(0, 40), () =>
    assert.equal(hasCredentialValue(text), true),
  );

test('回答の検査ではトークンなどの日本語表記に続く値も検出する', () => {
  assert.equal(hasCredentialValue('トークンの期限を確認する', true), false);
  assert.equal(hasCredentialValue('トークン: abcdef', true), true);
  assert.equal(hasCredentialValue('暗証番号は 123456 です', true), true);
});

// 秒数は計算機の混み具合で変わるため、入力を4倍にしたときの CPU 時間の比で調べる。
// 長さに比例すれば約4倍、2乗なら約16倍になる。
function growth(make) {
  const cost = (size) => {
    const text = make(size);
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const start = process.cpuUsage();
      hasCredentialValue(text);
      const { user, system } = process.cpuUsage(start);
      best = Math.min(best, user + system);
    }
    return best;
  };
  cost(4096);
  // 時計の分解能より短い処理は、比を求めずに合格とする。
  const large = cost(128 * 1024);
  return large < 100_000 ? 1 : large / cost(32 * 1024);
}
const repeated = {
  逆斜線: (n) => '\\'.repeat(n),
  逆斜線と語: (n) => 'token ' + '\\'.repeat(n) + 'x',
  認証の語: (n) => 'password '.repeat(n / 9),
  空白: (n) => 'password' + ' '.repeat(n),
  引用符: (n) => 'token' + '"'.repeat(n),
  閉じない文字列: (n) => 'token = "' + 'a!'.repeat(n / 2),
  区切り: (n) => 'token,'.repeat(n / 6),
  表: (n) => 'token: | a_-'.repeat(n / 12),
  日本語の改行: (n) => 'トークン　\n'.repeat(n / 6),
  引数: (n) => 'login(' + '"a",'.repeat(n / 4),
  タグ: (n) => '<a>token</a>'.repeat(n / 12),
  長い場所: (n) => '/token/abcd/efgh'.repeat(n / 16),
  鍵の接頭辞: (n) => 'ask'.repeat(n / 3),
};
for (const [name, make] of Object.entries(repeated))
  test('入力の長さに対して処理が急に増えない　' + name, () => {
    const ratio = growth(make);
    assert.ok(ratio < 10, '4倍の入力で ' + ratio.toFixed(1) + '倍');
  });
