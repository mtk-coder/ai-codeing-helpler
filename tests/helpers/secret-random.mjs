// 乱数で作った値を、値が置かれる文脈に入れる。種を固定し、失敗した入力をそのまま再現できる。
// 文脈の ‖ が値の位置。値はすべて合成。
export const contexts = {
  'ja qualifier colon': '本番DBのパスワード（読み取り用）：‖',
  'ja nyuuryoku': 'パスワードは ‖ を入力してください',
  'ja login': 'パスワードは ‖ でログインできます',
  'ja honban': 'パスワードは ‖ 本番環境用です',
  'ja changed': 'パスワードを ‖ に変えました',
  'ja previous': '以前のパスワード ‖ は使えません',
  'ja temp': '仮パスワード ‖ を発行しました',
  'ja mail': 'お客様の仮パスワードは下記です。\n\n‖\n\nログイン後に変更してください。',
  'ja mail2': 'アカウント情報\nID: tanaka\nパスワード: ‖\nURL: https://x.test/',
  'ja slack': '検証環境のトークンこれです ‖',
  'ja far table':
    'パスワードは下表のとおりです。\n\n| 環境 | 値 |\n|---|---|\n| 開発 | ******** |\n| 検証 | ******** |\n| 本番 | ‖ |',
  'ja list': '初期パスワード一覧\n- 田中: ********\n- 佐藤: ********\n- 鈴木: ********\n- 高橋: ‖',
  'ja arrow': 'パスワード変更 (旧→新): ******** → ‖',
  'ja kakko': '管理者でログイン（パスワード ‖）',
  'ja kakko2': '管理者（admin / ‖）でログインし、パスワード変更画面を開く',
  'ja step': '1. ユーザー名に admin、パスワードに ‖ を入れる',
  'ja test': 'テスト手順: パスワード欄に「‖」と入力する',
  'ja pin': '暗証番号（4桁）は ‖、変更は窓口で',
  'ja wifi': 'Wi-Fi SSID: office / パスワード: ‖ / 5GHz',
  'ja two': 'パスワードは社内共通の ‖ のままです',
  'en qual': 'Password for the staging admin: ‖',
  'en login': 'Log in with admin and password ‖ first',
  'en use': 'Use the password ‖ when prompted',
  'en was': 'The old password was ‖, now rotated',
  'en paren': 'staging login (password ‖)',
  'en slash': 'user/password: admin/‖',
  'en with': 'connect with user=app password=‖ host=db',
  'en note': 'NOTE: the API key we use in staging is ‖, do not share',
  'en steps': '1. Open the login page\n2. Enter password\n3. Type ‖\n4. Submit',
  'en far': 'Credentials are below.\n\nhost: db\nport: 5432\nuser: app\nvalue: ‖',
  env: 'DB_PASSWORD=‖',
  'env q': "DB_PASSWORD='‖'",
  'env comment': '# DB_PASSWORD の値\nX=‖',
  yaml: 'db:\n  password: ‖\n  host: x',
  'yaml nested': 'password:\n  prod: ‖\n  dev: ""',
  'yaml secrets': 'secrets:\n  db_main: "x"\n  db_sub: "‖"',
  ini: '[credentials]\nuser = app\npw = ‖',
  json: '{"user":"app","password":"‖"}',
  'json list': '{"tokens":["‖"]}',
  'json nest': '{"credentials":{"u":"app","p":"‖"}}',
  toml: '[secrets]\nmain = "‖"',
  docker: 'docker run -e TOKEN=‖ app',
  flag: 'app --user a --password ‖ --verbose',
  flag2: 'mysql -u root -p‖ # password',
  url: 'https://x.test/login?user=a&password=‖&x=1',
  hdr: 'X-Api-Key: ‖',
  auth: 'Authorization: Token ‖',
  cookie: 'Cookie: theme=dark; sid=‖',
  'js const': "const password = '‖';",
  'js comp': "if (password === '‖') return true;",
  'js call': "await login({ user: 'a', password: '‖' });",
  'js pos': "await signIn('a', '‖'); // password login",
  'js fill': "await page.fill('#password', '‖');",
  'js append': "form.append('password', '‖');",
  'js param': "params.set('token', '‖');",
  'js default': "function connect(user, password = '‖') {}",
  'js env': "const secret = process.env.SECRET ?? '‖';",
  'js sep': "// 管理者のパスワード\nconst initial = '‖';",
  'js map': "const passwords = new Map([['admin', '‖']]);",
  'js arr': "const tokens = ['x', '‖'];",
  'js hash': "bcrypt.hashSync('‖', 10) // password",
  py: 'PASSWORD = "‖"',
  'py kw': 'connect(user="a", password="‖")',
  'py get': 'token = cfg.get("token", "‖")',
  java: 'props.setProperty("password", "‖");',
  sql: "CREATE USER app IDENTIFIED WITH caching_sha2_password BY '‖';",
  'sql ins': "INSERT INTO users(name,password) VALUES('a','‖');",
  test: "test('login', () => { expect(auth('a', '‖')).toBe(true) }) // password",
  xml: '<password>‖</password>',
  xml2: '<property name="password" value="‖"/>',
  html: '<input type="password" name="p" value="‖">',
  'md table': '| user | password | role |\n|---|---|---|\n| a | ******** | x |\n| b | ‖ | y |',
  csv: 'id,password\n1,********\n2,‖',
  log: 'login failed user=a password=‖ ip=10.0.0.1',
  diff: '-  password: x\n+  password: ‖',
  'url path': 'https://x.test/api/token/‖/info',
  'form fill': 'await page.getByLabel("Password").fill("‖");',
  'form value': '<label>パスワード<input name="p" value="‖"></label>',
  'form steps': '1. メールアドレスに a@example.test\n2. パスワードに ‖\n3. 送信を押す',
  'sql update': "UPDATE users SET password = '‖' WHERE id = 1;",
  'sql alter': "ALTER ROLE app WITH PASSWORD '‖';",
  'table wide':
    '| 環境 | 利用者 | パスワード |\n|---|---|---|\n| 開発 | dev | 別途 |\n| 検証 | stg | 別途 |\n| 本番 | admin | ‖ |',
  'table after':
    'パスワードは下表のとおりです。\n\n| 環境 | 利用者 | 値 |\n|---|---|---|\n| 開発 | dev | 別途 |\n| 本番 | admin | ‖ |',
  'tab table': '環境\tパスワード\n開発\t別途\n本番\t‖',
  'code throw': "if (!password) password = '‖';",
  'code array': "const users = [['admin', '‖']]; // password",
};

const digits = '0123456789';
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const symbols = '!@#$%^&*-_=+./?';
export const kinds = {
  base64風8: [letters + digits + '+/', 8],
  base64風12: [letters + digits + '+/', 12],
  base64風16: [letters + digits + '+/', 15, '='],
  base64風24: [letters + digits + '+/', 24],
  記号入り8: [letters + digits + symbols, 8],
  記号入り10: [letters + digits + symbols, 10],
  記号入り14: [letters + digits + symbols, 14],
  英数字8: [letters + digits, 8],
  '16進16': [digits + 'abcdef', 16],
  数字4: [digits, 4],
  数字8: [digits, 8],
  数字区切り: [digits, 4, '-####-####'],
};

export function* randomInputs(seed, count) {
  let state = seed;
  const next = (size) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * size);
  };
  for (const [kind, [alphabet, length, suffix = '']] of Object.entries(kinds))
    for (const [context, template] of Object.entries(contexts))
      for (let i = 0; i < count; i++) {
        let value = '';
        while (value.length < length) value += alphabet[next(alphabet.length)];
        value += suffix.replace(/#/g, () => digits[next(10)]);
        // 英字だけの値は、この下限の対象ではない。
        if (/^[A-Za-z]+$/.test(value)) continue;
        // URL の場所に数字だけが入る形は既知の制約。記号は URL に直接書けない。
        if (context === 'url path' && !/^(?=.*[A-Za-z])[A-Za-z0-9]+$/.test(value)) continue;
        yield { seed, kind, context, value, text: template.replace('‖', () => value) };
      }
}
