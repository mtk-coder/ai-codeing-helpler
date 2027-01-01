import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPublic, checkText } from '../../../app/integrations/claude.mjs';
import { inspectSecrets, reviewCautions } from '../../../app/core/secret-text.mjs';
import { reasons } from '../../../app/core/secret-reasons.mjs';
import { daily } from '../../helpers/secret-daily.mjs';
import { ordinary, reviewed, shapes, expand as rebuild } from '../../helpers/secret-reviewed.mjs';
import { combinations, commonValues, contexts } from '../../helpers/secret-shapes.mjs';

// 値はすべて合成。期待値は「停止」「確認」（送信前に利用者が確かめる）「通過」。
// 改行は \n、鍵の形は {NAME} で書き、実行時に values から組み立てる。
// レビューで使われた機密の形 210件。
const secrets = [
  ['停止', 'password=hunter2x9'],
  ['停止', 'password = hunter2x9'],
  ['停止', 'password: hunter2x9'],
  ['停止', 'password hunter2x9'],
  ['停止', 'password\nhunter2x9'],
  ['停止', 'password:\nhunter2x9'],
  ['停止', 'password "hunter2x9"'],
  ['停止', 'password="hunter2x9"'],
  ['停止', "password='hunter2x9'"],
  ['停止', 'パスワード=hunter2x9'],
  ['停止', 'パスワード：hunter2x9'],
  ['停止', 'パスワード＝hunter2x9'],
  ['停止', 'パスワードは hunter2x9'],
  ['停止', 'パスワードは「hunter2x9」です'],
  ['停止', 'パスワード「hunter2x9」'],
  ['停止', 'パスワード　hunter2x9'],
  ['停止', 'パスワード\nhunter2x9'],
  ['停止', 'パスワード：\nhunter2x9'],
  ['停止', 'パスワード → hunter2x9'],
  ['停止', '秘密鍵は hunter2x9'],
  ['停止', '秘密鍵 hunter2x9'],
  ['停止', '認証情報 admin / hunter2x9'],
  ['停止', '認証情報: admin / hunter2x9'],
  ['停止', 'token hunter2x9'],
  ['停止', 'token\nhunter2x9'],
  ['停止', 'API key hunter2x9'],
  ['停止', 'API key: hunter2x9'],
  ['停止', 'API key\nhunter2x9'],
  ['停止', 'API key is hunter2x9'],
  ['停止', 'Password for admin: hunter2x9'],
  ['停止', 'password (prod): hunter2x9'],
  ['停止', 'the password for the db is hunter2x9'],
  ['停止', 'API key for Stripe: hunter2x9'],
  ['停止', 'token for staging = hunter2x9'],
  ['停止', 'password of root is hunter2x9'],
  ['停止', 'password [prod] = hunter2x9'],
  ['停止', 'パスワード（本番）: hunter2x9'],
  ['停止', 'パスワード(prod)は hunter2x9'],
  ['停止', 'パスワード 管理者 admin 用は hunter2x9'],
  ['停止', 'パスワードは本番環境の管理者アカウント用に設定したもので hunter2x9 です'],
  ['停止', 'パスワードはadminがhunter2x9です'],
  ['停止', 'パスワードは DB が hunter2x9 です'],
  ['停止', 'password: |\n  hunter2x9'],
  ['停止', 'password: >-\n  hunter2x9'],
  ['停止', 'password:\n  - hunter2x9'],
  ['停止', 'password: &pw hunter2x9'],
  ['停止', 'password: !!str hunter2x9'],
  ['停止', 'password:\n  value: hunter2x9'],
  ['停止', 'password:\n  default: hunter2x9'],
  ['停止', 'kind: Secret\ndata:\n  db: {B64}'],
  ['停止', 'user,password\nadmin,hunter2x9'],
  ['停止', '| user | password |\n|---|---|\n| admin | hunter2x9 |'],
  ['停止', 'user\tpassword\nadmin\thunter2x9'],
  ['停止', 'ID: admin\nパスワード\n  hunter2x9'],
  ['停止', 'password,user\nhunter2x9,admin'],
  ['停止', '<tr><th>password</th><td>hunter2x9</td></tr>'],
  ['停止', '<add key="password" value="hunter2x9" />'],
  ['停止', '<entry key="password">hunter2x9</entry>'],
  ['停止', '<property name="password">hunter2x9</property>'],
  ['停止', '<password type="plain">hunter2x9</password>'],
  ['停止', 'password=$uperS3cret9'],
  ['停止', 'password=&x9Kd7Qz2'],
  ['停止', 'password=(x9Kd7Qz2'],
  ['停止', 'password={x9Kd7Qz2'],
  ['停止', 'password=;x9Kd7Qz2'],
  ['停止', 'password=|x9Kd7Qz2'],
  ['停止', 'password=***x9Kd7Qz2'],
  ['停止', 'password=Secure@2024'],
  ['停止', 'password=Secure!hunter2'],
  ['停止', 'DB_PASSWORD=Empty#2024'],
  ['停止', 'password=None@12345'],
  ['停止', 'password=string#9Kd'],
  ['停止', 'secret=base64:3q2x7wHunter9'],
  ['停止', 'password: md5 {HEX}'],
  ['停止', 'password: sha256:abc123def456'],
  ['停止', 'password="p@s-s!w"'],
  ['停止', 'password="Ab!cD#"'],
  ['停止', 'Server=db;Password=MySecretPassword;User=app'],
  ['停止', 'Server=db;User=app;Password=MySecretPassword'],
  ['停止', 'Password=db_password_prod;User=app'],
  ['停止', 'Server=db;Password=hunter2x9;User=app'],
  ['確認', 'password=user.smith'],
  ['確認', 'password=config.hunter'],
  ['確認', 'DB_PASSWORD=session.key'],
  ['停止', 'postgres://app:hunter2x9@db/app'],
  ['停止', 'redis://:hunter2x9@db'],
  ['停止', 'jdbc:mysql://db/app?user=a&password=hunter2x9'],
  ['停止', 'AccountKey=hunter2x9==;token=hunter2x9'],
  ['停止', 'DB_PASSWORD=hunter2x9'],
  ['停止', 'export API_KEY=hunter2x9'],
  ['停止', 'DB_PASSWORD="hunter2x9"'],
  ['確認', 'password=12'],
  ['停止', 'password=ab'],
  ['停止', '{"password":"hunter2x9"}'],
  ['停止', '{"password":{"value":"hiddenvalue"}}'],
  ['停止', '{"password":{"value":"hunter2x9"}}'],
  ['停止', '{"password":["hiddenvalue"]}'],
  ['停止', '{"password":\n "hiddenvalue"}'],
  ['停止', '{"password":12345678}'],
  ['停止', '{"passwords":12345678}'],
  ['停止', '{"key":"password","value":"hunter2x9"}'],
  ['停止', '{"type":"password","secretValue":"hunter2x9"}'],
  ['停止', '{"name":"password","data":"hunter2x9"}'],
  ['停止', '{"token":{"id":"hiddenvalue"}}'],
  ['停止', '{"password":"hidden value"}'],
  ['停止', 'Authorization: Bearer hunter2x9'],
  ['停止', 'Authorization: Basic {BASIC}'],
  ['停止', 'Authorization: Token hunter2x9'],
  ['停止', 'Authorization Basic {BASIC}'],
  ['停止', 'Bearer hunter2x9'],
  ['停止', 'Bearer token-hunter2x9'],
  ['停止', 'Bearer auth.hunter2x9'],
  ['停止', 'X-API-Key: hunter2x9'],
  ['停止', 'Cookie: sid=hunter2x9'],
  ['停止', 'Set-Cookie: sid=hunter2x9; HttpOnly'],
  ['停止', 'Cookie: secure; sid=hunter2x9'],
  ['停止', "curl -H 'Authorization: Bearer {BEARER}'"],
  ['停止', 'login --password hunter2x9'],
  ['停止', 'login --password=hunter2x9'],
  ['停止', 'login --password hiddenvalue'],
  ['停止', 'login --api-key hunter2x9'],
  ['停止', 'login --token "hiddenvalue"'],
  ['停止', 'login -password hiddenvalue'],
  ['停止', 'cmd /password:hiddenvalue'],
  ['停止', '--password\nhunter2x9'],
  ['停止', 'const password = "hiddenvalue";'],
  ['停止', 'const password = `hiddenvalue`;'],
  ['停止', 'password := "hiddenvalue"'],
  ['停止', 'password = """\nhunter2x9\n"""'],
  ['停止', 'char password[] = "hiddenvalue";'],
  ['停止', 'String password = new String("hiddenvalue");'],
  ['確認', 'setPassword("hiddenvalue")'],
  ['停止', 'setPassword("hunter2x9")'],
  ['停止', 'setPassword("admin", "hunter2x9")'],
  ['確認', 'setPassword("admin", "hiddenvalue")'],
  ['停止', 'login({ user, password: "hiddenvalue" })'],
  ['確認', 'const token = decode("hiddenvalue")'],
  ['停止', 'const password = cond ? "hiddenvalue" : ""'],
  ['停止', 'password = ENV.fetch("X", "hiddenvalue")'],
  ['停止', 'password = config("db.password", "hiddenvalue")'],
  ['確認', 'password.set("hiddenvalue")'],
  ['停止', 'password.value = "hunter2x9"'],
  ['確認', 'password.equals("hiddenvalue")'],
  ['停止', 'password += "hunter2x9"'],
  ['停止', 'const password = {\n  value: "hunter2x9" }'],
  ['停止', 'const password = [\n  "hunter2x9" ]'],
  ['停止', 'const password = /* prod */ "hiddenvalue"'],
  ['停止', 'const password: string = "hiddenvalue"'],
  ['停止', 'const token: string = "hunter2x9"'],
  ['確認', 'let password: Option<String> = Some("hiddenvalue")'],
  ['確認', 'define("PASSWORD", "hiddenvalue")'],
  ['停止', 'define("PASSWORD", "hunter2x9")'],
  ['停止', 'os.environ["PASSWORD"] = "hiddenvalue"'],
  ['停止', 'password == "hiddenvalue"'],
  ['停止', '"hiddenvalue" == password'],
  ['停止', '"hunter2x9" === password'],
  ['確認', "const passwordMessage = 'hiddenvalue'"],
  ['確認', 'password abcdefgh'],
  ['確認', 'パスワード abcdefgh'],
  ['停止', 'パスワードは abcdefgh'],
  ['停止', 'パスワードはabcdefghです'],
  ['確認', 'パスワードは abcdefgh を使う'],
  ['確認', 'パスワードは abcdefgh で、ID は admin'],
  ['確認', 'パスワード「abcdefgh」'],
  ['停止', 'パスワード：abcdefgh'],
  ['停止', 'password is abcdefgh'],
  ['確認', 'password is abcdefgh, user is admin'],
  ['確認', 'password "abcdefgh"'],
  ['確認', 'token abcdefgh'],
  ['確認', '秘密鍵 abcdefgh'],
  ['確認', 'password correct horse battery staple'],
  ['確認', 'password ab12'],
  ['確認', 'パスワード ab12'],
  ['確認', 'パスワードは ab12'],
  ['確認', '暗証番号は 1234'],
  ['確認', 'password 1234'],
  ['停止', 'password=1234'],
  ['確認', 'token 123'],
  ['停止', 'password=hun\nter2x9'],
  ['停止', 'pass​word=hunter2x9'],
  ['停止', 'password=​hunter2x9'],
  ['通過', 'p a s s w o r d = hunter2x9'],
  ['停止', 'password=\\\nhunter2x9'],
  ['停止', 'password hunter2x9'],
  ['停止', 'password　=　hunter2x9'],
  ['停止', 'ｐａｓｓｗｏｒｄ=hunter2x9'],
  ['停止', 'password_hunter2x9'],
  ['停止', 'token-hunter2x9'],
  ['停止', 'tokenhunter2x9'],
  ['停止', 'password                    hunter2x9'],
  ['停止', 'password..... hunter2x9'],
  ['停止', 'password (rotate quarterly, owner: ops) hunter2x9'],
  ['停止', '{ANT}'],
  ['停止', '{SK}'],
  ['停止', '{GHP}'],
  ['停止', '{PAT}'],
  ['停止', '{AKIA}'],
  ['停止', '{AIZA}'],
  ['停止', '{XOX}'],
  ['停止', '{JWT}'],
  ['停止', '{LIVE}'],
  ['停止', '{GLPAT}'],
  ['停止', '{NPM}'],
  ['停止', 'token {LIVE}'],
  ['停止', 'token for CI {GLPAT}'],
  ['停止', '{KEYHEAD}\nsynthetic'],
  ['停止', '-----BEGIN CERTIFICATE-----\nx'],
  ['停止', 'AWS secret access key\n{AWS}'],
  ['停止', 'aws_secret_access_key = {AWS}'],
  ['停止', 'secret for AWS is {AWS}'],
];

// レビューで使われた正当な文章とコード 92件。
const benign = [
  ['通過', 'ログイン画面のパスワード検証を直したい'],
  ['通過', 'パスワードの最小長を 8 文字から 12 文字へ変更'],
  ['通過', 'パスワードは12文字以上'],
  ['確認', 'パスワードは 12 文字以上で abc123 のような単純値を拒否'],
  ['通過', 'token の期限を 30 分にする'],
  ['通過', 'トークンの更新処理を修正'],
  ['通過', 'API key をログに出さない'],
  ['通過', 'Validate the password before saving.'],
  ['通過', 'Reset password email is sent twice'],
  ['通過', 'the token expires after 3600 seconds'],
  ['通過', 'password must contain at least 1 digit'],
  ['通過', '認証エラー error 時の表示を直す'],
  ['通過', '秘密鍵をリポジトリーに置かない'],
  ['通過', 'cookie に HttpOnly を付ける'],
  ['通過', 'authorization middleware を追加'],
  ['通過', 'const token = getToken();'],
  ['通過', 'const tokens = [];'],
  ['通過', 'const tokens = [\n  first,\n  second\n];'],
  ['通過', 'if (!password) throw new Error("required");'],
  ['通過', 'password: z.string().min(8)'],
  ['通過', 'password: Joi.string().min(8).required()'],
  ['通過', 'password VARCHAR(255) NOT NULL'],
  ['通過', 'CREATE TABLE users (id INT, password TEXT NOT NULL);'],
  ['通過', 'SELECT password FROM users WHERE id = ?'],
  ['通過', 'password = hash(password)'],
  ['通過', 'password := getPassword()'],
  ['通過', 'token = tokens[i]'],
  ['通過', 'const token = match[1];'],
  ['通過', 'for (const token of tokens) {'],
  ['通過', 'tokenizer.next()'],
  ['通過', 'const cookie = parse(header);'],
  ['通過', 'private String password;'],
  ['通過', 'self.password = password'],
  ['通過', 'this.password = password;'],
  ['通過', 'def login(self, password: str) -> bool:'],
  ['通過', 'password: str = Field(min_length=8)'],
  ['通過', 'token: str | None = None'],
  ['通過', 'import { hashPassword } from "./password.js";'],
  ['通過', "import cookie from 'cookie';"],
  ['通過', "require('cookie-parser')"],
  ['通過', 'app.use(cookieParser());'],
  ['通過', 'app.use(cookieParser("x"));'],
  ['通過', 'expect(res.cookie).toBe(undefined)'],
  ['通過', 'password_hash = bcrypt.hashpw(pw, salt)'],
  ['通過', 'const isValid = await bcrypt.compare(password, user.passwordHash);'],
  ['通過', '"cookie": "^0.6.0"'],
  ['通過', '"jsonwebtoken": "^9.0.2"'],
  ['通過', 'input[type=password] { color: red }'],
  ['通過', 'type="password" autocomplete="new-password"'],
  ['通過', '<input type="password" id="password1">'],
  ['通過', 'token.length > 0 ? token : null'],
  ['通過', 'const secretKey = await crypto.subtle.generateKey()'],
  ['通過', 'max_tokens=1024'],
  ['通過', 'csrf_token = generate_csrf()'],
  ['通過', '{{ csrf_token() }}'],
  ['通過', 'パスワード: 必須'],
  ['通過', 'パスワード: 8〜64文字'],
  ['通過', 'パスワード：英数字 8 文字以上'],
  ['通過', 'password: required, min 8 chars'],
  ['通過', '- password: 8 characters minimum'],
  ['通過', 'password は平文で保存しない'],
  ['通過', 'パスワードポリシー (NIST SP 800-63B) に合わせる'],
  ['通過', 'token の検証で 401 を返す'],
  ['通過', 'API key rotation を 90 日ごとに実施'],
  ['通過', 'Cookie の SameSite=Lax を設定'],
  ['通過', 'const { token } = req.cookies;'],
  ['通過', 'const token = req.cookies.token;'],
  ['通過', 'const token = localStorage.getItem("token");'],
  ['通過', 'localStorage.setItem("token", token);'],
  ['通過', 'headers.Authorization = `Bearer ${token}`'],
  ['通過', 'return res.status(401).json({ error: "invalid token" });'],
  ['通過', 'function verifyToken(token, secret) { return jwt.verify(token, secret); }'],
  ['通過', 'process.env.API_KEY ?? ""'],
  ['通過', 'if (token === undefined) return;'],
  ['通過', 'if (password.length < 8) return false;'],
  ['通過', 'const passwordRegex = /^(?=.*[A-Z]).{8,}$/;'],
  ['通過', 'password = request.form["password"]'],
  ['通過', 'password = request.POST.get("password")'],
  ['通過', 'let password = readline();'],
  ['通過', 'String token = request.getHeader("Authorization");'],
  ['通過', 'var password = Console.ReadLine();'],
  ['通過', 'credentials: "include"'],
  ['通過', "fetch(url, { credentials: 'same-origin' })"],
  ['通過', 'withCredentials: true'],
  ['通過', 'secret をコードから環境変数へ移す'],
  ['通過', 'token: undefined'],
  ['通過', 'パスワードは漏えいしないようにする'],
  ['通過', 'パスワードはSHA-256ではなくArgon2idで保存'],
  ['通過', '// TODO: password check'],
  ['通過', 'const token = user.token;'],
  ['通過', 'token = secrets.token_urlsafe(32)'],
  ['通過', 'const token = randomBytes(32).toString("hex");'],
];

// 上の一覧にない書き方。特定の文字列だけに合わせた対応になっていないことを確かめる。
const variations = [
  ['停止', 'API key (staging)\n\n  - k3yV4lue9'],
  ['停止', 'パスワードはこちらです。\nhunter2x9'],
  ['停止', '| 項目 | 値 |\n|---|---|\n| パスワード | hunter2x9 |'],
  ['停止', 'service,token,owner\nmail,k3yV4lue9,ops'],
  ['停止', 'password: >\n  MySecretPassword'],
  ['停止', 'spring.datasource.password=MySecretPassword'],
  ['停止', 'url=jdbc:x;password=db_password_prod;ssl=true'],
  ['停止', 'DB_PASSWORD=Valid@2024'],
  ['停止', 'PASSWORD=String1234!'],
  ['停止', 'admin のパスワードを hunter2x9 に変更'],
  ['停止', 'hunter2x9 が管理者のパスワードです'],
  ['停止', "password = '''\nhunter2x9\n'''"],
  ['停止', "setApiKey('k3yV4lue9')"],
  ['停止', "login('admin', 'hunter2x9')"],
  ['停止', 'await signIn("admin", "hunter2x9")'],
  ['停止', "INSERT INTO users (name, password)\nVALUES ('admin', 'hunter2x9');"],
  ['停止', "INSERT INTO users (name, password) VALUES ('admin', 'hunter2x9');"],
  ['停止', "auth: { token: 'k3yV4lue9' }"],
  ['停止', 'password = "Tr0ub4dor&3"'],
  ['停止', 'パスワード（初期値・変更前）は hunter2x9'],
  ['停止', 'password -> hunter2x9'],
  ['停止', 'Password for the staging admin account is:\nhunter2x9'],
  ['停止', '<password>\n  hunter2x9\n</password>'],
  ['停止', 'password:\n\n    hunter2x9'],
  ['停止', 'DB_PASSWORD: !vault hunter2x9'],
  ['停止', 'トークンの値：k3yV4lue9'],
  ['停止', "const token = 'k3yV4lue9';"],
  ['停止', 'const token = k3yV4lue9;'],
  ['停止', "var token = first || 'hiddenvalue';"],
  ['停止', 'password := "hiddenvalue"'],
  ['停止', 'self.password = "hiddenvalue"'],
  ['停止', 'self.password = hiddenvalue'],
  ['停止', '"password": "1.2.3"'],
  ['停止', "credentials: 'admin:hunter2x9'"],
  ['停止', "passwordRegex = 'hunter2x9'"],
  ['確認', "login('admin', 'hiddenvalue')"],
  ['確認', '| user | password |\n|---|---|\n| admin | hiddenvalue |'],
  ['確認', 'user,password\nadmin,hiddenvalue'],
  ['確認', 'パスワード\nhiddenvalue'],
  ['確認', 'password foobarbaz'],
  ['通過', 'const token = epoch;'],
  ['通過', 'const token = lastItem\n  ? first(node)\n  : last(node);'],
  ['通過', '  user, password,\n  first, second,'],
  ['通過', '| 項目 | 型 | 必須 |\n|---|---|---|\n| password | string | はい |'],
  ['通過', 'risk-assessment と token の更新を確認する'],
  ['通過', 'Bearer token の期限を確認する'],
  ['通過', 'tokens: 128000'],
  ['通過', "password: The user's current password"],
  [
    '通過',
    "export async function login(req, res) {\n  const { email, password } = req.body;\n  const user = await users.findByEmail(email);\n  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {\n    return res.status(401).json({ error: 'メールアドレスまたはパスワードが違います' });\n  }\n  const token = jwt.sign({ sub: user.id }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '15m' });\n  res.cookie('session', token, { httpOnly: true, secure: true, sameSite: 'lax' });\n}",
  ],
  [
    '通過',
    "class LoginForm(forms.Form):\n    password = forms.CharField(widget=forms.PasswordInput)\n\n    def clean_password(self):\n        password = self.cleaned_data['password']\n        validate_password(password)\n        return password",
  ],
  [
    '通過',
    'services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}\n      POSTGRES_USER: app\n    image: postgres:17',
  ],
  ['通過', 'properties:\n  password:\n    type: string\n    format: password\n    minLength: 12'],
  [
    '通過',
    '<label for="password">パスワード</label>\n<input id="password" type="password" class="mt-2 rounded-lg border-2" autocomplete="current-password">',
  ],
  [
    '通過',
    '"dependencies": {\n    "cookie-parser": "~1.4.7",\n    "express": "^5.1.0",\n    "jsonwebtoken": "^9.0.2"\n  }',
  ],
  [
    '通過',
    'interface Session {\n  token: string;\n  refreshToken?: string;\n  expiresAt: Date;\n}',
  ],
  ['停止', 'password（管理画面）\n\n```\nq8Zt3mLw\n```'],
  ['停止', 'ログイン情報\nID: ops\nパスワード: q8Zt3mLw'],
  ['停止', 'pw と token は q8Zt3mLw と r7Yk2nPx です'],
  ['停止', '<tr><td>password</td>\n<td>q8Zt3mLw</td></tr>'],
  ['停止', '<td>API key</td>\n  <td>q8Zt3mLw</td>'],
  ['停止', '"credentials": {\n  "user": "ops",\n  "pass": "q8Zt3mLw"\n}'],
  ['停止', 'credentials:\n  username: ops\n  key: q8Zt3mLw'],
  ['停止', 'secret:\n  aws:\n    id: q8Zt3mLw'],
  ['停止', 'name;password;role\nops;q8Zt3mLw;admin'],
  ['停止', 'mongodb://ops:q8Zt3mLw@db'],
  ['停止', 'env:\n  - name: API_TOKEN\n    value: q8Zt3mLw'],
  ['停止', 'export TOKEN=q8Zt3mLw'],
  ['停止', 'set PASSWORD=q8Zt3mLw'],
  ['停止', '$env:API_KEY = "q8Zt3mLw"'],
  ['停止', 'token: "q8Zt-3mLw"'],
  ['停止', 'パスワードを忘れたので q8Zt3mLw を使ってください'],
  ['停止', '初期パスワードは「q8Zt3mLw」。変更してください'],
  ['停止', 'use q8Zt3mLw as the password'],
  ['停止', 'the db password: `q8Zt3mLw`'],
  ['停止', 'password = os.environ.get("PW") or "MySecretPassword"'],
  ['停止', "cfg['password'] = 'MySecretPassword'"],
  ['停止', 'private String password = "MySecretPassword";'],
  ['停止', '@Value("${db.password:MySecretPassword}")'],
  ['停止', 'PASSWORD: "MySecretPassword"'],
  ['停止', 'spring:\n  datasource:\n    password: MySecretPassword'],
  ['停止', 'password: MySecretPassword'],
  ['停止', 'DB_PASSWORD=db_password_prod'],
  ['停止', 'Password=MyDbPassword'],
  ['停止', 'token=user_token_prod;x=1'],
  ['停止', "client.login({ username: 'ops', password: 'q8Zt3mLw' })"],
  ['停止', 'new Client("ops", "q8Zt3mLw") // password'],
  ['停止', 'conn = connect(user="ops", password="MySecretPassword")'],
  ['停止', "axios.get(url, { headers: { Authorization: 'q8Zt3mLw' } })"],
  ['停止', 'cookie: session=q8Zt3mLw'],
  ['停止', 'パスワード＝ｑ８Ｚｔ３ｍＬｗ'],
  ['停止', 'const password = isProd ? "MySecretPassword" : ""'],
  ['停止', 'password=\n\nq8Zt3mLw'],
  ['停止', '- パスワード\n  - q8Zt3mLw'],
  ['停止', 'パスワードは以下のとおりです。\n\n管理者: q8Zt3mLw\n閲覧: r7Yk2nPx'],
  [
    '通過',
    'app.use(session({ secret: process.env.SESSION_SECRET, cookie: { maxAge: 86400000, secure: true } }));',
  ],
  ['通過', "const { data } = await axios.post('/api/v1/login', { email, password });"],
  [
    '通過',
    "it('rejects an expired token', async () => {\n  const token = createToken({ expiresIn: -1 });\n  const res = await request(app).get('/me').set('Authorization', `Bearer ${token}`);\n  expect(res.status).toBe(401);\n});",
  ],
  ['通過', "if (!token) {\n  return res.status(401).json({ message: 'Unauthorized' });\n}"],
  ['通過', "const [password, setPassword] = useState('');"],
  [
    '通過',
    '<TextField label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />',
  ],
  ['通過', '@Column({ length: 255 })\npassword: string;'],
  ['通過', 'password: { type: String, required: true, minlength: 12, select: false },'],
  ['通過', 'resetToken String? @unique\nexpiresAt DateTime?'],
  ['通過', 'ALTER TABLE users ADD COLUMN password_hash VARCHAR(255) NOT NULL;'],
  [
    '通過',
    "SECRET_KEY = os.environ['SECRET_KEY']\nDEBUG = False\nALLOWED_HOSTS = ['example.test']",
  ],
  ['通過', "hashed = bcrypt.hashpw(password.encode('utf-8'), bcrypt.gensalt(rounds=12))"],
  ['通過', 'token := r.Header.Get("X-Auth-Token")'],
  [
    '通過',
    'func (s *Service) Login(ctx context.Context, email, password string) (string, error) {',
  ],
  ['通過', 'PasswordEncoder encoder = new BCryptPasswordEncoder(12);'],
  [
    '通過',
    'http.csrf(csrf -> csrf.csrfTokenRepository(CookieCsrfTokenRepository.withHttpOnlyFalse()));',
  ],
  ['通過', "$password = $_POST['password'];\n$hash = password_hash($password, PASSWORD_ARGON2ID);"],
  ['通過', 'Rails.application.credentials.dig(:aws, :access_key_id)'],
  [
    '通過',
    'パスワードの再設定メールのリンクは24時間で無効にし、トークンは1回だけ使えるようにする。',
  ],
  ['通過', '1. パスワード\n2. メールアドレス\n3. 電話番号'],
  ['通過', '認証情報の扱い\n\n- ログに出さない\n- 90日ごとに更新する'],
  ['通過', '## Authentication\n\nSend the API key in the X-API-Key header.\n\nGET /v1/users'],
  ['通過', 'token の有効期限は 3600 秒、更新用は 30 日'],
  [
    '通過',
    '| 観点 | 対策 |\n|---|---|\n| パスワード | bcrypt でハッシュ化 |\n| token | 15分で失効 |',
  ],
  ['通過', "const cookieOptions = { httpOnly: true, sameSite: 'strict', maxAge: 60 * 60 * 1000 };"],
  ['通過', 'SELECT id, token, created_at FROM sessions WHERE user_id = $1'],
  [
    '通過',
    '- name: Login\n  run: echo "${{ secrets.GITHUB_TOKEN }}" | docker login ghcr.io -u ${{ github.actor }} --password-stdin',
  ],
  ['通過', 'curl -H "Authorization: Bearer $TOKEN" https://example.test/api'],
  ['通過', 'パスワード画面の担当は TASK-12 と TASK-15'],
  ['通過', 'token の検証は RFC 7519 と OWASP ASVS 5.0 の V3 に従う'],
  ['通過', "expect(screen.getByLabelText('パスワード')).toBeVisible();"],
  ['通過', 'const tokenPattern = /^[A-Za-z0-9_-]{43}$/;'],
  [
    '通過',
    "import { verifyToken } from '../lib/auth.js';\nimport { users } from '../db/schema.js';",
  ],
  ['通過', 'type Credentials = {\n  username: string;\n  password: string;\n};'],
  ['通過', 'password.length >= 12 && /[0-9]/.test(password)'],
  ['通過', "const secret = await getSecret('db/main');"],
  ['通過', 'let token = null;\nlet timer = 0;'],
  ['通過', '${DB_PASSWORD:?required}'],
  ['停止', '${DB_PASSWORD:-hiddenvalue}'],
];

const values = {
  AWS: ['wJalrSynthetic', 'K7MDENG', 'bPxRfiCYSYNTHETICK'].join('/'),
  HEX: '5f4dcc3b5aa765d6' + '1d8327deb882cf99',
  B64: 'aHVudG' + 'VyMng5',
  BASIC: 'dXNlcj' + 'pwYXNz',
  JWT: ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxIn0', 'c3ludGg'].join('.'),
  ANT: 'sk-' + 'ant-api03-synthetic0',
  SK: 'sk-' + 'synthetic00',
  GHP: 'ghp' + '_synthetic',
  PAT: 'github' + '_pat_synth',
  AKIA: 'AKIA' + 'ABCDEFGHIJKLMNOP',
  AIZA: 'AIza' + 'a1'.repeat(16),
  XOX: 'xoxb' + '-synthetic',
  LIVE: 'sk' + '_live_synthetic0001',
  GLPAT: 'glpat' + '-synthetic0001',
  BEARER: 'hunter' + '2x9',
  NPM: 'npm' + '_synthetic00001',
  KEYHEAD: '-----BEGIN ' + 'PRIVATE KEY-----',
};
const expand = (text) => text.replace(/\{([A-Z]\w+)\}/g, (all, key) => values[key] ?? all);

// 送信時と同じ検査を通し、停止・確認・通過のどれになるかを返す。
function level(text) {
  try {
    checkText(text, '');
  } catch {
    return '停止';
  }
  return inspectSecrets(text).cautions.length ? '確認' : '通過';
}

for (const [name, rows] of Object.entries({
  secrets,
  benign,
  variations,
  reviewed,
  shapes,
  ordinary,
  daily: daily.map((text) => ['通過', text]),
}))
  test('機密検査の期待値　' + name + ' ' + rows.length + '件', async (t) => {
    for (const [expected, text] of rows)
      await t.test(expected + '　' + text.replaceAll('\n', '⏎').slice(0, 50), () =>
        assert.equal(level(rebuild(expand(text))), expected),
      );
  });

test('件数の合計を固定し、停止から通過への後退を見逃さない', () => {
  const count = (rows) =>
    ['停止', '確認', '通過'].map((name) => rows.filter(([expected]) => expected === name).length);
  assert.deepEqual(count(secrets), [181, 28, 1]);
  assert.deepEqual(count(benign), [0, 1, 91]);
  assert.deepEqual(count(reviewed), [203, 113, 14]);
  assert.deepEqual(count(shapes), [20, 5, 12]);
  assert.deepEqual(count(ordinary), [3, 1, 136]);
});

// 語だけで停止していた以前の検査。緩めた範囲を測る基準にする。
function stoppedBefore(text) {
  try {
    checkPublic(text, '');
    return false;
  } catch {
    return true;
  }
}

test('機密の形は、以前の検査で停止していれば通過しない', () => {
  const rows = [...secrets, ...reviewed, ...shapes].map(([, text]) => rebuild(expand(text)));
  assert.deepEqual(
    rows.filter((text) => stoppedBefore(text) && level(text) === '通過'),
    [],
  );
});

test('語・区切り・値・構造の組み合わせは、許可した理由なしに通過しない', () => {
  const total = { 停止: 0, 確認: 0, 通過: 0 };
  const passed = {};
  const unexpected = [];
  for (const { text, structure, value } of combinations()) {
    const result = level(text);
    total[result]++;
    if (result !== '通過' || !stoppedBefore(text)) continue;
    passed[value] = (passed[value] ?? 0) + 1;
    // 通してよいのは、記入例の <admin> と、文の中に置かれた普通の単語だけ。
    const example = /<V>|\{\{V\}\}/.test(structure) && ['window', 'admin'].includes(value);
    const ordinaryWord = contexts.includes(structure) && commonValues.includes(value);
    if (!example && !ordinaryWord) unexpected.push(text);
  }
  assert.deepEqual(unexpected, []);
  assert.deepEqual(total, { 停止: 15007, 確認: 12761, 通過: 219 });
  assert.deepEqual(passed, { window: 68, admin: 68, 桜咲く: 41 });
});

test('通過した語には、公開している理由が必ず付く', () => {
  const texts = [
    ...[...secrets, ...benign, ...variations, ...reviewed, ...ordinary].map(([, text]) => text),
    ...daily,
  ];
  const used = new Set();
  for (const text of texts)
    for (const { name, reason } of inspectSecrets(rebuild(expand(text))).passed) {
      assert.ok(Object.hasOwn(reasons, reason), name + ' ' + reason + ' ' + text);
      used.add(reason);
    }
  // 使われない理由を残さない。
  assert.deepEqual([...used].sort(), Object.keys(reasons).sort());
});

test('確認が20件を超えても残りの件数を示し、すべての値を伏せる', () => {
  const letters = [...'abcdefghijklmnopqrstuvwxyz'];
  const secretWords = letters.map((letter) => 'kxvqmz' + letter);
  const text = secretWords.map((value) => 'password ' + value).join('\n');
  const review = reviewCautions([['依頼文', text]]);
  assert.equal(review.rows.length, 20);
  assert.equal(review.notice.moreCautions, 6);
  assert.deepEqual(review.notice.cautions, review.rows);
  const shown = JSON.stringify(review.hidden({ model: 'sample', messages: [{ content: text }] }));
  for (const value of secretWords) assert.ok(!shown.includes(value));
  assert.ok(!JSON.stringify(review.notice).includes('kxvqmz'));
  assert.deepEqual(reviewCautions([['依頼文', '本文']]).notice, {});
});

test('記号を含む値も例外を出さずに伏せ、JSON に変換した本文でも表示しない', () => {
  for (const value of ['correct-horse-x', 'horse[abc]', 'horse+abc', 'horse?abc', 'horse\\abc']) {
    const text = 'password ' + value;
    const review = reviewCautions([['依頼文', text]]);
    assert.equal(review.rows.length, 1, value);
    const content = JSON.stringify([{ path: 'a', text }]);
    const shown = review.hidden({ messages: [{ content }] }).messages[0].content;
    assert.match(shown, /password .*●●●●/);
    assert.ok(!/horse|abc/.test(shown), shown);
  }
});

test('短い値を伏せても、モデル名やほかの番号は変えない', () => {
  const review = reviewCautions([['依頼文', 'password=5']]);
  assert.equal(review.rows.length, 1);
  assert.deepEqual(review.hidden({ model: 'sample-5-5', text: 'password=5 and 15' }), {
    model: 'sample-5-5',
    text: 'password=●●●● and 15',
  });
});
