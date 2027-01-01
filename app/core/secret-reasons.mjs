import { suspicious } from './secret-floor.mjs';

// 認証の語と結び付く「値の候補」を列挙し、通してよい理由を説明できない候補を返す。
// 既定は確認。ここにある理由のどれかに当てはまるときだけ通す。
export const reasons = {
  none: '語の後ろに値の位置がない',
  prose: '一般的な語だけの説明',
  reference: '変数や関数の参照',
  version: '依存の版',
  mask: '伏せ字、差込記法、空の値',
  term: '方式名、型、製品名',
  measure: '長さ、期限、件数、番号',
  key: '欄の名前、属性、パス、短い引数',
};

export const names =
  'password|passwd|secret|token|api[_. -]?key|authorization|cookie|private[_. -]?key|credentials?|パスワード|秘密鍵|認証情報|シークレット|アクセスキー|トークン|暗証番号|合言葉';
export const nameOnly = new RegExp(names, 'iu');
const whole = new RegExp('^(?:' + names + ')s?$', 'iu');
export const algorithm =
  /^(?:argon2(?:id?|d)?|bcrypt|scrypt|pbkdf2|md5|sha-?\d+(?:-\d+)?|hmac(?:-?sha-?\d+)?|[hrep]s\d{3}|aes(?:-?\d+)?(?:-?(?:gcm|cbc|ctr))?|ed25519|x25519|rsa(?:-?\d+)?|oauth-?\d?(?:\.\d)?|base(?:32|64)(?:url)?|utf-?8|http\/?\d(?:\.\d)?|tls\d?(?:v?\d(?:\.\d)?)?|(?:cve|cwe|rfc|iso|asvs|sp)-?[\d.:-]+|hex|jwt|jws|jwe|totp|saml|oidc)$/i;
export const words =
  /^(?:null|undefined|true|false|none|nil|string|number|boolean|bool|str|bytes|text|char|varchar|any|unknown|void|never|object|required|optional|missing|empty|blank|invalid|valid|expired|incorrect|wrong|hashed|encrypted|stored|httponly|secure|samesite|lax|strict|redacted|masked|placeholder)$/i;
// 製品名、規格、データベースやコードの用語。
const terms = new Set(
  (
    'slack stripe notion figma jira confluence zoom teams discord twilio sendgrid shopify salesforce hubspot paypal ' +
    'claude haiku opus sonnet anthropic openai gemini gpt ' +
    'git npx yarn curl wget sudo bash zsh powershell chmod grep echo cat jest vitest pytest playwright ssh sshpass openssl htpasswd psql mysqldump redis-cli kubectl oc aws gcloud ' +
    'redis postgresql postgres mysql sqlite mongodb dynamodb memcached aws iam ssm sts kms s3 gcp azure cloudflare vercel netlify heroku vault kubernetes k8s docker github gitlab bitbucket jenkins google apple microsoft facebook ' +
    'keycloak okta auth0 cognito firebase supabase nginx apache envoy istio node nodejs deno bun react vue angular svelte nextjs express django flask rails laravel spring fastapi nestjs prisma typeorm sequelize ' +
    'chrome safari firefox edge windows macos linux ubuntu ios android python java kotlin swift golang rust php ruby typescript javascript csharp html css json yaml toml xml csv sql graphql rest grpc http https url uri uuid ulid ' +
    'oauth oauth2 openid pkce saml ldap sso mfa otp totp webauthn passkey passkeys fido csrf xsrf xss cors csp ssrf idor owasp asvs nist tls ssl mtls ssh gpg pgp jwt jws jwe jwk jwks hmac nonce iv salt pepper argon bcrypt ' +
    'localstorage sessionstorage indexeddb websocket webhook cdn dns smtp imap sms vpn waf siem sentry datadog splunk grafana prometheus terraform ansible helm npm pnpm yarn pip maven gradle eslint semgrep codeql gitleaks trivy snyk ' +
    'int integer bigint smallint float double decimal date datetime timestamp varchar varbinary binary blob clob enum serial array list map dict tuple optional option result promise future field charfield column index primary foreign unique default not null references constraint ' +
    'env dotenv stdin stdout stderr cli api ui ux app web db orm crud dto dao sdk ide ci cd pr url id ids sid jti sub aud iss exp iat nbf scope ascii unicode regex cron ttl lru utc ip ipv4 ipv6 async await sync mutex cookiejar'
  ).split(' '),
);
// 認証の説明に使う一般的な英単語。ここにない語は値かもしれないため、確認の対象にする。
const vocabulary = new Set(
  (
    'the a an and or not no nor of for to in on at as by with without within from into onto via per if when while until before after about above below against among around behind beyond despite since through toward upon whether ' +
    'than that this these those it its is are was were be been being has have had having can cannot could must should shall will would may might need needs does do did done only also then again once twice here there where why how who whom whose which what ' +
    'i me my we us our you your he she they them their someone anyone everyone nobody nothing something anything everything itself themselves user users customer customers client clients admin admins administrator administrators developer developers owner owners operator member members guest guests visitor attacker attackers team ' +
    'new old same first second third last next previous current other another different similar such own very too still never always often sometimes usually already yet soon later now today daily weekly monthly instead rather quite just even both each every either neither all any some many much more most less least few several enough ' +
    'across between during inside outside over under up down out off back away forward together alone near far left right top bottom front end start begin middle side half full part whole ' +
    'key keys value values name names type types text string strings number numbers data file files folder path paths url link links email emails mail address page pages screen screens form forms field fields input inputs output outputs button box checkbox label labels title header headers footer body row rows column columns table tables cell line lines word words letter letters character characters char chars digit digits symbol symbols bit bits byte bytes ' +
    'login logout signin signup signout auth session sessions account accounts profile role roles permission permissions policy policies rule rules scope scopes claim claims grant grants access level levels group groups tenant tenants ' +
    'reset change changes update updates refresh rotate rotates revoke revokes renew renews expire expires issue issues create creates delete deletes remove removes add adds insert set sets get gets put post patch read reads write writes save saves store stores load loads send sends receive receives return returns pass passes throw throws catch call calls run runs use uses show shows hide hides display print prints open opens close closes check checks verify verifies validate validates compare compares match matches mismatch reject rejects accept accepts allow allows deny denies block blocks require requires ask asks enter enters type leave leaves keep keeps kept make makes made take takes give gives go goes come comes see sees look looks find finds found lose loses lost fail fails work works break breaks fix fixes handle handles support supports include includes contain contains exist exists remain remains appear appears happen happens cause causes avoid avoids prevent prevents protect protects ensure ensures enforce enforces move moves replace replaces convert converts copy copies share shares parse parses decode decodes encode encodes encrypt encrypts decrypt decrypts hash hashes sign signs log logs track tracks count counts limit limits test tests review reviews scan scans audit audits report reports ' +
    'policy strength length size format pattern complexity entropy minimum maximum min max rate limiter quota usage budget cost price time times date day days hour hours minute minutes second seconds millisecond year years month months week weeks period interval duration lifetime expiry window delay timeout age version versions release releases ' +
    'server servers service services host hosts port endpoint endpoints route routes router handler handlers middleware gateway proxy provider providers issuer audience resource resources request requests response responses payload parameter parameters param params argument arguments option options config configuration setting settings environment environments variable variables constant property properties attribute attributes object objects class classes model models module modules package packages library libraries function functions method methods script scripts code codes flow flows step steps process job jobs task tasks queue worker thread event events hook hooks callback state states status error errors warning warnings failure failures success exception message messages notice alert alerts prompt dialog modal popup toast banner tooltip ' +
    'cache caches storage vault bucket database databases backup backups record records entry entries history repository repo branch commit commits build builds deploy deployment production prod staging stage development dev local localhost remote cloud container cluster network internet browser browsers device devices mobile desktop ' +
    'security safe safely unsafe secure securely insecure risk risks threat threats attack attacks vulnerability vulnerabilities leak leaks leakage theft exposure breach breaches brute force replay injection guard guards gate gates jar bearer basic digest scheme schemes algorithm algorithms signature signatures certificate certificates chain nonce salt plain plaintext ciphertext text raw clear public private internal external protected visible hidden ' +
    'required optional missing empty blank invalid valid expired wrong incorrect correct weak strong long short longer shorter large small big high low higher lower fast slow simple complex common unique random fixed static dynamic global single double multiple extra additional specific general special normal standard custom default defaults original initial final main real actual true false null undefined none unknown ' +
    'good bad better best worse worst easy hard possible impossible available unavailable active inactive enabled disabled ready pending opaque stateless stateful idempotent readable writable equal unequal identical ' +
    'one two three four five six seven eight nine ten zero because although though unless otherwise therefore however thus so but like else except ' +
    'problem bug bugs question questions answer answers reason reasons example examples case cases note notes detail details description documentation document documents doc docs spec specs specification requirement requirements design plan guide manual reference source sources target targets result results effect impact scope feature features behavior behaviour logic design approach solution ' +
    'util utils helper helpers manager store context consent stuffing spraying bucket metadata discovery introspection exchange federation delegation impersonation lookup lifecycle blacklist blocklist allowlist whitelist denylist denied granted sent built bound shown written read seen known given taken gone held left put cut ' +
    'manager secrets sleep retry retries cleanup setup teardown mock stub fixture fixtures seed migration migrations schema schemas query queries index indexes key pair pairs map list lists array item items element elements node nodes tree root loop condition branch merge diff change changelog ' +
    'stolen forgotten broken chosen hashed salted transparent thanks ' +
    'idea ideas caps captcha older newer longest shortest ' +
    'risk assessment management disk employee flag meter tool tools steal restart restarts invalidate migrate complain cover covers false positive folder signup banner consent review reviewer project manager customer support document upload download import export search filter sort preview edit editor draft publish approve approval comment notify notification schedule calendar chart dashboard analytics metric metrics monitor alerting trace tracing incident outage recovery restore rollback retry queue batch stream chunk buffer thread lock unlock deadlock race memory leak performance optimize refactor cleanup rename split merge extract inline wrap unwrap mount unmount render layout style theme color icon image avatar banner menu navigation sidebar tab breadcrumb pagination scroll drag drop focus blur hover click tap swipe gesture keyboard shortcut accessibility locale translation timezone currency ' +
    'rfc cve cwe iso pci gdpr soc ' +
    'ai project projects stop mkdir src href rel null application applications system systems program software website site web portal product products team company order orders payment payments invoice purchase cart shop store ' +
    'dashboard epoch console logger actions summary anywhere ' +
    'encoder decoder validator generator parser builder repository controller hasher rotation widget ' +
    "please thanks help want wants wanted would like let lets us make sure should try tries tried could it's don't doesn't isn't can't won't user's didn't aren't shouldn't mustn't"
  ).split(' '),
);
// 一般的な語でも、初期パスワードとしてよく使われるものは値の位置では確認する。
const risky =
  /^(?:admin|administrator|root|test|guest|user|default|pass|secret|password|passwd|changeme|welcome|demo|sample|example|public|private|hidden|master|login|postgres|mysql|redis|oracle|ubuntu|docker|local|localhost|dev|prod|staging|open|service|system|app|web|db)s?$/i;
// 認証の語の状態を表す語。
const state = new RegExp(
  words.source +
    '|^(?:weak|strong|long|short|stale|fresh|opaque|safe|unsafe|insecure|public|private|visible|hidden|unique|random|correct|stateless|stateful|ready|active|inactive|available|unavailable|necessary|important|dangerous|readable|plain|plaintext|static|dynamic|present|absent|revoked|rotated|leaked|exposed|compromised|not|too|input|output|include|omit|int|integer|uuid|varchar|bytea|blob|datetime|timestamp|date|float|array|list|dict|map|mixed|self|this|env|write|read|older|newer|longer|shorter|stronger|weaker|off|on|yes|no|enabled|disabled)$',
  'i',
);
const inflected =
  /^(?!.*(?:ss|[^aeiouy]{5}))[a-z]{3,}(?:ing|ed|tion|sion|ment|ness|able|ible|ize[sd]?|ise[sd]?|ally|ity|ance|ence)$/i;
// 長さや期限を表す欄。値は数字でも認証値ではない。語の一部（admin の min など）には当てない。
const measure =
  /^(?:ttl|expir\w*|age|timeout|lifetime|duration|length|len|size|min|max|minlength|maxlength|minimum|maximum|count|limit|rate|cost|rounds|bits?|bytes?|hours?|minutes?|seconds?|days?|ms|port|version|revision|retries|attempts|interval|window|budget|usage|tokens|index|offset|position|width|height|status|line|row|id)$/i;
export const measured = (label) => pieces(label).some((part) => measure.test(part));
const measuredJapanese =
  /(?:上限|下限|期限|期間|回数|件数|長さ|文字数|桁数|最小|最大|最低|最長|間隔|時間|費用|コスト|強度|番号|行|版|割合|率|数)[^、。]{0,6}$/u;
export const unit =
  /^\s*(?:[〜～~-]\s*\d+\s*)?(?:文字|桁|[かヶケカ箇]所|種類|bits?\b|bytes?\b|chars?\b|characters?\b|digits?\b|秒|分|時間|日(?!本)|週|月|年|件|個|回|行|つ|種|本(?!番)|段|人|台|版|章|節|項|円|時|歳|%|％|ms\b|s\b|m\b|h\b|d\b|days?\b|hours?\b|minutes?\b|seconds?\b|min\b|sec\b|times?\b|attempts?\b|req\b|requests?\b|KiB|MiB|KB|MB|以上|以下|未満|から|まで|番|つの|を返|が返|エラー|応答|になっ)/i;
export const product =
  /^(?:chrome|safari|firefox|edge|node|nodejs|windows|win|ios|android|python|py|java|jdk|php|ruby|ubuntu|macos|debian|webkit|react|vue|angular|es|ecma|oauth|utf|sha|ipv|http|tls|v|p|sp|cve|cwe|rfc|iso|pr|issue|task|spec|change|plan|rule|design|check|step|phase|owasp|asvs|a|m|l)[-_ #]?v?\d{1,4}(?:[.-]\d{1,4})*$/i;
// 日本語の説明に現れる語と助詞。これがない短い日本語は合言葉の可能性がある。
const japaneseProse =
  /[をにでともへやのがは]|する|した|して|ない|ます|です|こと|必須|任意|不要|必要|なし|あり|有効|無効|文字|以上|以下|未満|保存|禁止|変更|入力|出力|設定|確認|表示|利用|使用|管理|暗号|平文|ハッシュ|検証|認証|期限|更新|発行|失効|再設定|再発行|未設定|未定|未|済|同上|空|非表示|英数字|数字|記号|英字|環境変数|テスト|画面|機能|漏|型|文|値|欄|項目|種類|説明|例|参照|省略|後述|前述|自動|手動|毎回|都度|対象|方式|形式|共通|案件|ログ|エラー|サーバー|ブラウザ|データ|ファイル|ません|よう|情報|内容|権限|端末|設計|構成|周り|比較|キー|メール|電話|住所|氏名|名前|ユーザー|ログイン|アカウント|大事|大切|重要|安全|危険|簡単|複雑|可能|不可|同じ|共有|対応|実装|修正|追加|削除|検討|相談|登録|取得|送信|受信|通信|処理|実行|生成|作成|利用者|担当|問題|原因|影響|範囲|結果|理由|目的|方針|手順|条件|仕様|仕組|[るたいす]$/u;

const pieces = (value) =>
  value
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9']+/)
    .filter(Boolean);
function common(word) {
  const lower = word.toLowerCase();
  return (
    vocabulary.has(lower) ||
    inflected.test(lower) ||
    (/s$/.test(lower) && vocabulary.has(lower.slice(0, -1)))
  );
}
// 文字種から値かもしれない語。どの通過理由よりも優先して確認に回す。
const doubtful = (run) =>
  !product.test(run) && suspicious(run, (word) => technical(word) || pieces(word).every(familiar));
const technical = (word) =>
  words.test(word) || algorithm.test(word) || terms.has(word.toLowerCase()) || product.test(word);
const familiar = (word) => common(word) || technical(word) || whole.test(word);

// 役割を表す語と認証の語だけでできた識別子（例 accessToken、hashedPassword）。
const role =
  /^(?:access|refresh|id|session|user|new|old|current|raw|plain|hashed|encoded|encrypted|decrypted|signed|csrf|xsrf|reset|verification|confirm|confirmed|api|auth|bearer|client|request|input|next|previous|stored|saved|expected|actual|provided|given|generated|valid|invalid|expired|jwt|hash|digest|value|header|get|create|issue|verify|parse|read|load|encode|decode|sign|validate|by|from|to|is|has|t|e|s|p|k)$/i;
function namedReference(word) {
  if (!/^[a-z_$][\w$]*$/.test(word) || !nameOnly.test(word)) return false;
  const parts = pieces(word);
  return parts.length > 1 && parts.every((part) => role.test(part) || whole.test(part));
}

// maxTokens や PasswordEncoder のように、認証の語と一般的な語だけでできた名前。
const declaredName = (value) =>
  /^[A-Za-z_$][\w$]*$/.test(value) &&
  nameOnly.test(value) &&
  !/^(?:my|our)/i.test(value) &&
  pieces(value).length > 1 &&
  pieces(value).every(familiar);

const blankMask = /^(?:[*x.…•_●\s?-]*|bearer|basic)$/i;
const japaneseMask = new RegExp(names + '|キー|値|入力|設定|ここ|省略|任意|環境変数', 'iu');
// 空白、引用符、かっこ、日本語で区切られた文字列。欄の名前と値は分けて返す。
function runs(text) {
  const found = [];
  for (const { 0: whole, index } of text.matchAll(/[^\s"'`,;()[\]{}<>\P{ASCII}]+/gu)) {
    // mysql -p値 のように、短い引数に続く値。
    const short = /^-p(?=[^-])/.test(whole) ? 2 : 0;
    if (short) {
      found.push({ run: whole.slice(short), index: index + short });
      continue;
    }
    const label = /^-{0,2}[A-Za-z][\w.-]*(?:=|:(?!\/\/|\\))(?=[^=])/.exec(whole)?.[0] ?? '';
    const named = /^-*[a-z_.-]+.$/.test(label) || pieces(label).some(familiar);
    if (label && named && !doubtful(label.slice(0, -1)))
      found.push({ run: whole.slice(label.length), index: index + label.length });
    else found.push({ run: whole, index });
  }
  return found;
}
// 差込記法を取り除き、記法の中が認証の語や一般的な語でなければ候補として残す。
function unmask(value) {
  return value
    .replace(
      /\$\{\{[^{}]*\}\}|\$\{[\w.[\]()\s]*\}|\$\([^()]*\)|(?<![A-Za-z\d.])\$(?:[a-z]+(?:_[a-z]+|[A-Z][a-z]+)*|[A-Z][a-z]{2,}(?:[A-Z][a-z]{2,})*|[A-Z_]{2,}\d?)\$?(?![\w$!@#%^&*+=?~-])|%[A-Z_]{2,}%|%[sdv]\b|\$\d+(?![\w$!@#%^&*+=?~/-])/g,
      '',
    )
    .replace(/\$\{[^{}:]*:?-?([^{}]*)\}/g, '$1')
    .replace(/<([^<>]*)>|\{\{([^{}]*)\}\}|\{([\w.]*)\}/g, (_, a, b, c) =>
      (/[A-Za-z]/.test(a ?? b ?? c) &&
        pieces(a ?? b ?? c).every(familiar) &&
        !/[^\x20-\x7e]/.test(a ?? b ?? c)) ||
      japaneseMask.test(a ?? b ?? c) ||
      /[\w$]\(/.test(a ?? b ?? c) ||
      referenced((a ?? b ?? c).trim() + ',')
        ? ''
        : ' ' + (a ?? b ?? c) + ' ',
    )
    .trim();
}
const located =
  /^(?:\.{0,2}\/|~\/|@\/|[a-z][\w-]*:\/\/|#|\.|\[)[^\s=@]*$|^@?[\w.-]+(?:\/[\w.{}:*-]+)+$|^[\w-]+\.(?:[cm]?[jt]sx?|json|ya?ml|md|txt|py|rb|go|rs|java|php|html|css|toml|lock|svg|png|test|example|local)$/i;

const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
// 1つの候補を調べ、通してよい理由の名前を返す。説明できなければ undefined。
export function explain(raw, { direct = false, phrase = false, label = '', after = '' } = {}) {
  const value = unmask(raw.trim());
  if (blankMask.test(value)) return 'mask';
  if (runs(value).some(({ run }) => doubtful(run))) return;
  // 値を差し込む Cookie の文字列。
  if (
    /^[\w-]+=(?:;\s*(?:path|domain|expires|max-age|samesite|secure|httponly)\b(?:=[^;]*)?)+$/i.test(
      value,
    )
  )
    return 'mask';
  if (/^your[-_ ]/i.test(value) && pieces(value).every(familiar)) return 'mask';
  if (/^\P{ASCII}/u.test(value) || japanese.test(value)) {
    // 日本語と英数字のどちらでもない文字で書かれた値。
    if (/\p{L}/u.test(value.replace(new RegExp(japanese, 'gu'), '').replace(/[A-Za-zー々]/g, '')))
      return;
    return whole.test(value) || japaneseProse.test(value) || !/[\p{L}\p{N}]/u.test(value)
      ? 'prose'
      : undefined;
  }
  if (/^[^\p{L}\p{N}]*$/u.test(value)) return 'none';
  if (/^\d[\d\s*+._-]*$/.test(value) && measured(label)) return 'measure';
  if (/^[\d.,:_]+$/.test(value))
    return measured(label) || unit.test(after) || /^\d+\.\d/.test(value) ? 'measure' : undefined;
  if (
    /^\d+[a-z%]{1,3}$/i.test(value) &&
    (measured(label) || /^\d+(?:ms|[smhdw]|px|em|rem|vh|vw|%|kb|mb)$/i.test(value))
  )
    return 'measure';
  // COOKIE_NAME = "sid" のような、名前を持つ欄。
  if (
    /[A-Za-z\d_-](?:_name|Name|_header|Header|_prefix|Prefix)$/.test(
      label.replace(/_[A-Z]+$/, (s) => s.toLowerCase()),
    ) &&
    /^[A-Za-z][\w.-]*$/.test(value)
  )
    return 'key';
  // 値の位置に1語だけあるときは、型、状態、方式名、認証の語だけを値ではないとみなす。
  if (direct && /^[A-Za-z]+$/.test(value) && !state.test(value) && !algorithm.test(value))
    return whole.test(value) && !risky.test(value) ? 'term' : undefined;
  if (technical(value)) return direct && risky.test(value) ? undefined : 'term';
  if (located.test(value) || /^(?:samesite=\w+|max-age=\d+|same-origin|include|omit)$/i.test(value))
    return 'key';
  const parts = pieces(value);
  if (!parts.length) return 'none';
  if (
    direct &&
    (parts.some((part) => risky.test(part)) || (parts.length > 1 && !/[\s、]/.test(value)))
  )
    return namedReference(value) ? 'reference' : undefined;
  // 環境変数の名前と、claude-haiku-5-5 のような番号付きの名前。
  if (!direct && /^[A-Z]+(?:_[A-Z]+)+$/.test(value) && familiar(parts.at(-1))) return 'key';
  if (
    !direct &&
    !/\s/.test(value) &&
    /\d/.test(value) &&
    parts.length > 1 &&
    familiar(parts[0]) &&
    parts.every((p) => familiar(p) || /^\d{1,4}$/.test(p))
  )
    return 'term';
  // 語の羅列は合言葉の可能性がある。条件や認証の語を含む文だけを説明とみなす。
  if (phrase && parts.length > 2 && !nameOnly.test(value) && !explaining.test(value)) return;
  return parts.every(familiar) ? 'prose' : undefined;
}
const explaining =
  /\b(?:must|should|shall|may|can|cannot|will|not|required|optional|with|for|to|by|from|when|if|in|at|on|per|only|never|least|most|than|or|characters?|hash\w*|encrypted|stored|user|users|login)\b/i;

// 引用符のない右辺が、文法上または名前から参照と分かる場合。
const roots =
  /^(?:req|request|res|response|ctx|context|this|self|process|os|env|config|cfg|settings|options|opts|params|body|input|user|account|session|data|row|props|state|form|event|args|headers|credentials|crypto|bcrypt|argon|jwt|dto|payload|result|match|secrets|import|store|auth|client|service|std|e|r|c|u|t|m)$/i;
export function referenced(text, { key = '', declared = false, spaced = false } = {}) {
  const [word] = /^[A-Za-z_$@][\w$]*(?:(?:\??\.|::|->)[A-Za-z_$][\w$]*)*[!?]?/.exec(text) ?? [];
  if (!word || words.test(word)) return false;
  const rest = text.slice(word.length);
  if (/^(?:\(|\[|<[\w<>,\s[\]]*>\()/.test(rest)) return true;
  if (/\?\./.test(word) || (spaced && /^\s*\?\?/.test(rest))) return true;
  const parts = word.split(/\??\.|::|->/);
  const last = parts.at(-1);
  if (parts.length > 1)
    return (
      whole.test(last) ||
      (whole.test(parts[0]) && common(last)) ||
      (nameOnly.test(last) && pieces(last).length > 1 && pieces(last).every(familiar)) ||
      (roots.test(parts[0].replace(/^[$@]/, '')) &&
        (nameOnly.test(last) ||
          /^(?:body|value|headers?|data|text|id|current|env|[A-Z][A-Z\d_]*)$/.test(last) ||
          parts.some((p) => nameOnly.test(p) && p !== parts[0])))
    );
  if (/^\$\w/.test(word)) return !doubtful(/^[^\s"'`,;()[\]{}<>]*/.exec(text)[0]);
  if (
    declared &&
    !/^(?:my|our)/i.test(word) &&
    pieces(word).every((p) => common(p) || role.test(p) || whole.test(p)) &&
    /^\s*(?:[;,)?]|$|\|\||&&|\.)/.test(rest)
  )
    return true;
  if (word.toLowerCase() === key.toLowerCase() && (spaced || /^\s*[,;)}\]]/.test(rest)))
    return true;
  return (namedReference(word) || declaredName(word)) && (spaced || /^\s*[,;)}\]]/.test(rest));
}

const version = /^(?:[~^]?\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)[.\d]*)?|workspace:[*^~]|latest)$/;
const neutral =
  /^(?:type|format|description|title|name|names|id|key|message|error|label|summary|user|username|role|roles|in|on|kind|apiversion|namespace|host|hostname|engine|driver|scheme|schema|method|path|url|uri|href|src|class|classname|for|htmlfor|autocomplete|placeholder|rel|lang|language|action|component|testid|aria-\w+|data-[\w-]+|algorithm|alg|charset|encoding|status|mode|samesite|credentials|cache|redirect|image|tag|expiresin|expires_in|metadata|impact|code|reason|note|connectionstring)$/i;
const markup =
  /^(?:label|button|h[1-6]|th|option|legend|title|a|p|small|summary|li|span|strong|b|code|div)$/i;

// 行の中の文字列を調べる。欄の名前、属性、添字、読み込み元は値ではない。
function literals(line, skip) {
  const found = [];
  const imported =
    /^\s*(?:import\b|export\b[^=]*\bfrom\b|from\s+\S+\s+import\b|#include|use\s)|\brequire\(/.test(
      line,
    );
  for (const match of line.matchAll(/(["'`])((?:(?!\1)[^\n])*)\1/g)) {
    const [text, , value] = match;
    const start = match.index;
    const before = line.slice(Math.max(0, start - 60), start);
    const after = line.slice(start + text.length, start + text.length + 30);
    if (!value.trim()) continue;
    // 語そのものを含む文字列は、around が語の側から調べる。
    if (start < skip && start + text.length > skip) continue;
    const label =
      /["']?([\w:$-]+)["']?\s*(?:=>|[!=]==?|[:=])\s*[bfru@$L]{0,2}$/i.exec(before)?.[1] ?? '';
    if (
      imported ||
      (/^\s*:(?!:)/.test(after) && !/\bcase\s*$/.test(before)) ||
      (neutral.test(label) && !nameOnly.test(label))
    ) {
      found.push({ reason: 'key' });
      continue;
    }
    const accessor =
      /[\w$)\]]\[\s*$/.test(before) ||
      /(?:\b(?:[Gg]et\w*|[Hh]eader|headers|[Ee]nv\w*|var|fetch|serialize|has(?:[A-Z]\w*)?|delete|remove\w*|find\w*|query\w*|select\w*|locator|param|cookie|clearCookie|input|setHeader|setItem|append|field|column|index|Column|it|test|describe|Error|info|warn|debug|error|log|t|i18n|msg|dig|use(?:State|Ref)|createHmac|createHash|toString|encode|digest|split|join|startsWith|endsWith|includes|replace|sign|verify|update|on|emit|route|post|put|patch|navigate|redirect|goto|url_for|expect|status|string|text|integer))\(\s*$/.test(
        before,
      );
    const single = /^\s*[)\]]/.test(after) && !/,\s*$/.test(before);
    // errors.push('password') のような、欄の名前だけの引数。
    if (whole.test(value) && single && /\(\s*$/.test(before)) found.push({ reason: 'key' });
    else if (version.test(value)) found.push({ reason: 'version' });
    else if (value.length <= 2) found.push({ reason: 'key' });
    else if (
      accessor &&
      (single || /^\s*,/.test(after)) &&
      !/(?:type|fill|toBe|equal)/i.test(before.slice(-12))
    )
      found.push(
        (/\s/.test(value) || /^[\w./:#[\]="'$-]+$/.test(value)) &&
          !runs(value).some((r) => doubtful(r.run))
          ? { reason: 'key' }
          : { value },
      );
    else {
      // 代入の右辺と、値を渡す呼び出しの引数。
      const passed =
        !!label ||
        /(?:,|\?\?|\|\||\bor|<-|\{|\bcase|\(\s*[\w$]+\s+\.|[\w$]\()\s*$/.test(before) ||
        /^\.equals/.test(after) ||
        /\b(?:set\w*|with\w*|to(?:Be|Equal|StrictEqual)|equals?|fill|type)\(\s*$/i.test(before);
      const reason = explain(value, { label, direct: passed && /^[A-Za-z]+$/.test(value) });
      found.push(reason ? { reason } : { value });
    }
  }
  return found;
}

const separators =
  /(?::=|=>|[<>]=|->|→|⇒|===?|!==?|\|\|=|\?\?=|(?<![:([]|,\s?):(?!:)|[=~>–—|\t]| {2,}|\s-\s|は|が|\b(?:is|was|are|equals|being)\b|\b(?:chang|set|reset|updat|rotat)\w*\s+to\b)[ \t]*/giu;
const wordRun = /^[*_~`"'「『（(【[<#%\\]*([^\s"'`「」『』（）【】()[\]{},;|<>。、！？*]+)/u;

// 同じ行で、語と区切りで結ばれた値を順に調べる。
function separated(line, key, head) {
  const found = [];
  const seen = new Set();
  for (const match of line.matchAll(separators)) {
    const mid = line.slice(0, match.index);
    // 別の文や別の欄に移った後の区切りは、この語の値ではない。
    if (/[;{}。]|["'`]\s*,|&&|\|\||\?\s|[:=][^(]*\)|\.\s+[A-Z][a-z]*\s/.test(mid + match[0])) break;
    const operator = match[0].trim();
    let rest = line.slice(match.index + match[0].length);
    rest = rest.replace(/^!!?\w+\s+(?=\S)/, '').replace(/^[bfru]{1,2}(?=["'])/i, '');
    rest = rest.replace(/^(?:(?:await|return|typeof|new|yield|not)\s+|[!&]+)+/, '');
    if (/^(?:=|>)/.test(rest)) continue;
    const label =
      (/([\w-]+)["'\])}?]*\s*$/.exec(mid.slice(-60))?.[1] ?? (mid.trim() ? '' : key)) || key;
    // 正規表現の選択肢（password|token）は、表の区切りではない。
    const choice = operator === '|' && /\(\?|\]\?|\$\/|\\[bswd]|\)\$/.test(head + key + line);
    const direct = !choice && !/[はが]|is|was|are|being/.test(operator);
    const declared =
      /(?:^|[\s(])(?:const|let|var|val|final|public|private|static|def|String|auto)\b[^=;]*$/.test(
        head,
      ) && operator === '=';
    const spaced = /\s$/.test(mid) && /\s$/.test(match[0]);
    if (/^["'`]/.test(rest)) {
      if (neutral.test(label) && !nameOnly.test(label)) {
        found.push({ reason: 'key' });
        continue;
      }
      if (measured(label)) {
        found.push(inspect(rest, label));
        continue;
      }
      found.push(
        ...literals(rest.slice(0, 200), -1)
          .slice(0, 1)
          .map((item) => (direct && !neutral.test(label) ? inspect(rest, label) : item)),
      );
      continue;
    }
    if (/^\/(?!\/)/.test(rest) || /^[a-z][\w+.-]*:\/\//i.test(rest)) {
      found.push({ reason: 'key' });
      break;
    }
    // 引用符のない比較の右辺は、値ではなく変数になる。
    const compared =
      /^[!=]==?$/.test(operator) && /^[A-Za-z_$][\w$.]*\s*(?:$|[);,?]|&&|\|\|)/.test(rest);
    if (compared || referenced(rest, { key, declared, spaced })) {
      found.push({ reason: 'reference' });
      continue;
    }
    // { required: true } のような入れ子は、欄ごとに調べる。
    const inner = /^[[{](?!\{|[\w.]*\})([^\n]*)/.exec(rest)?.[1];
    if (inner !== undefined) {
      for (const part of inner.split(/[,{}[\]]/)) {
        const bare = /^\s*[\w$]+\s*$/.test(part) && explain(part);
        found.push(...(bare ? [{ reason: 'reference' }] : cells(part, 1)));
      }
      break;
    }
    if (/^#[\da-f]{3,8}\b/i.test(rest) && /colou?r/i.test(key + label)) {
      found.push({ reason: 'key' });
      continue;
    }
    // JSX の minLength={12}。
    if (measured(label) && /^\{\d+\}/.test(rest)) {
      found.push({ reason: 'measure' });
      continue;
    }
    const template =
      /^(?:\$?\{\{?[^{}\n]*\}{1,2}[^\s;,"'`]*|(?:\$\{\{?|\{\{|<|\{|\$|%)[^\n]*)/.exec(rest)?.[0];
    let value = template ? template.slice(0, 80) : wordRun.exec(rest)?.[1];
    if (!value) continue;
    // 「adminがabcdefghです」のように、助詞が値に直接続く場合。
    if (!direct) value = /^[\x21-\x7e]+/.exec(value)?.[0] ?? value;
    const at = rest.indexOf(value);
    const after = rest.slice(at + value.length);
    // 同じ値の繰り返しは一度だけ調べる。
    const id = [value, label, direct, after.slice(0, 80)].join('\n');
    if (seen.has(id)) continue;
    seen.add(id);
    if (/^(?:bearer|basic)$/i.test(value) && /^\s+\S/.test(after)) {
      const next = wordRun.exec(after.trim())?.[1] ?? '';
      const reason = explain(next);
      found.push(reason ? { reason } : { value: next });
      continue;
    }
    if (
      /^\d/.test(value) &&
      (measuredJapanese.test(mid) ||
        measured(label) ||
        (/^[1-5]\d\d$/.test(value) && /返/.test(after)))
    ) {
      found.push({ reason: 'measure' });
      continue;
    }
    // 日本語の文は助詞の後ろだけ、英文は語の羅列全体を見る。
    const phrase = direct
      ? (/^[A-Za-z'’]+(?:[ ,]+[A-Za-z'’]+){1,8}\.?(?=\s*$)/.exec(rest)?.[0] ?? value)
      : value;
    if (!direct && !/^[\x21-\x7e]/.test(value)) {
      const stated =
        /^[「『"]?([^\s。、「」『』"]{1,12}?)[」』"]?\s*(?:です(?!か)|だ|。|$|を使|でログイン)/u.exec(
          rest,
        )?.[1];
      const reason = stated ? explain(stated) : 'prose';
      found.push(reason ? { reason } : { value: stated });
      continue;
    }
    // 「は admin です」「is admin.」「changed to admin」のように、1語で言い切る形。
    const settled =
      !direct &&
      !/\?$/.test(value) &&
      (/^[」』"'`]?\s*(?:です(?!か)|だ|。|\.?\s*$|を使)/u.test(after) || /to$/i.test(operator));
    const reason = explain(phrase === value ? value.replace(/[.:?!]+$/, '') : phrase, {
      direct:
        (direct || settled) && phrase === value && !(settled && terms.has(value.toLowerCase())),
      phrase: phrase !== value,
      label,
      after,
    });
    found.push(reason ? { reason } : { value: phrase });
  }
  return found;
}
function inspect(text, label) {
  const value = /^(["'`])([^\n]*?)\1/.exec(text)?.[2] ?? '';
  const reason = version.test(value)
    ? 'version'
    : value
      ? explain(value, { direct: true, label })
      : 'mask';
  return reason ? { reason } : { value };
}

// 値を決める言い回し。普通の単語でも、状態や方式を表す語でなければ候補にする。
const settling = [
  /^[^\n。、;{}()]{0,60}?\b(?:to|be|being|became|remains?)\s+["'`]?([A-Za-z]{3,})["'`]?\s*(?:[.,;]|$)/i,
  /^[^\n。、;{}()]{0,20}?[にをはがで]\s*[「『"'`]?([A-Za-z]{3,}|[^\s\x21-\x7e。、「」『』をにへはがで]{2,8})[」』"'`]?\s*(?:を(?:入力|入れ|設定|使)|へ(?:変更|戻)|に(?:変更|統一|設定|固定|する|した|戻)|のまま|でした|でログイン|と(?:入力|入れ|設定|する|した))/u,
  /^\s*[「『"'`]?([A-Za-z]{3,})[」』"'`]?\s*で(?:登録|ログイン|入|開)/u,
];
const settledBefore =
  /[「『"'`]?([A-Za-z]{3,}|[^\s\x21-\x7e。、「」『』をにへはがで]{2,8})[」』"'`]?\s*(?:という|を)\s*(?:新しい|初期|仮の)?$/u;
function decided(line, head, own) {
  const values = settling.map((pattern) => pattern.exec(line)?.[1]);
  // 「to」の後ろは、値を変える動詞があるときだけ値とみなす。
  if (
    /^[^\n]*\bto\s+["'`]?[A-Za-z]+["'`]?\s*(?:[.,;]|$)/i.test(line) &&
    !/\b(?:set|chang\w*|reset\w*|updat\w*|switch\w*|equals?)\b/i.test(head + line)
  )
    values.shift();
  // 「パスワードabcで登録」のように、語に直接続く値。
  if (/^[にをはがで]/u.test(line)) values.push(/\P{ASCII}([A-Za-z]{3,})$/u.exec(own)?.[1]);
  // 「pass=値 # password」。
  if (/(?:#|\/\/)/.test(head))
    values.push(/^\s*[\w.-]+\s*=\s*([^\s"'`(){};]{3,})\s*(?:#|\/\/)/.exec(head)?.[1]);
  if (/^\s*(?:$|[にとへ]\s*(?:設定|する|した|変更|登録))/u.test(line))
    values.push(settledBefore.exec(head)?.[1]);
  return values
    .filter((value) => value && !nameOnly.test(value) && !explain(value, { direct: true }))
    .filter((value) => !inflected.test(value))
    .map((value) => ({ value }));
}

// 区切りがなく、語の直後または直前に置かれた語。
function adjacent(line, previous, own) {
  const found = [];
  // password(値) のような呼び出し。引数の文字列は literals が調べる。
  const argument = /^\(\s*([^()"'`]*?)\s*\)/.exec(line)?.[1];
  if (argument !== undefined) {
    const pass =
      !whole.test(own) || /^\d{1,3}$/.test(argument) || referenced(argument) || explain(argument);
    if (!pass) found.push({ value: argument });
    return found;
  }
  if (/^\(/.test(line)) return found;
  // 「password (本番) 値」の説明を取り除く。
  const noted = /^\s*[（(][^（()）]*[)）]\s*([A-Za-z0-9][^\s"'`,;。、]*)/u.exec(line);
  if (noted && !explain(noted[1], { after: line.slice(noted[0].length) }))
    found.push({ value: noted[1] });
  const next =
    /^[ \t]+["'`「『(（<*_]*([A-Za-z0-9][^\s"'`」』(（)）>,;*。、]*)(.*)$/u.exec(line) ??
    /^["'`」』)）]*[ \t]*[「『（(]\s*([\x21-\x7e]+?)\s*[」』）)](.*)$/u.exec(line);
  if (next && !/^[([=:{]|^\.\w/.test(next[2])) {
    const value = next[1].replace(/[.:!?]+$/, '');
    // 引用符やかっこで示した語は、値として書かれている。
    const marked = /^[ \t]*["'`「『]/.test(line);
    const reason =
      explain(value, { after: next[2], direct: marked }) ??
      (namedReference(value) || whole.test(value) || declaredName(value) ? 'reference' : undefined);
    found.push(reason ? { reason } : { value });
  }
  // 「パスワード、値」と「use 値 for the password」。
  const listedNext = /^\s*[,、./]\s*([A-Za-z0-9]{4,})\s*$/u.exec(line)?.[1];
  const used =
    /\b(?:use|using|enter|type|try)\s+["'`]?([^\s"'`]{4,})["'`]?\s+(?:for|as)\s+(?:[\w-]+\s+){0,4}$/i.exec(
      previous,
    )?.[1];
  for (const value of [listedNext, used]) if (value && !explain(value)) found.push({ value });
  // 「値 ← パスワード」。
  const arrowed = /([^\s]{2,})\s*(?:←|<-)\s*$/u.exec(previous)?.[1];
  if (arrowed && !explain(arrowed, { direct: true })) found.push({ value: arrowed });
  const enclosed = /^\s*[「『【]([^「」『』【】]{1,20})[」』】]/u.exec(line)?.[1];
  if (enclosed && !explain(enclosed, { direct: /^[A-Za-z]+$/.test(enclosed) }))
    found.push({ value: enclosed });
  // password correct horse … のような、区切りのない語の羅列。
  const listed = /^[ \t]+([a-z]+(?: [a-z]+){2,})\s*$/.exec(line)?.[1];
  if (listed && !explaining.test(listed) && !explain(listed)) found.push({ value: listed });
  // 「値 がパスワードです」「値 を使うトークン」。
  const lead =
    /(?<![#\x21-\x7e])([\x21\x22\x24-\x7e][\x21-\x7e]{2,})[」』"'`]?\s*(?:が|は|を|という|の)\s*[^\s。、\x21-\x7e]{0,8}$/u.exec(
      previous,
    )?.[1];
  if (lead) {
    const value = lead.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    const direct = /(?:が|は)\s*$/u.test(previous) && /^\s*(?:です(?!か)|だ|。|$)/u.test(line);
    const reason =
      !value || (!direct && /^\d{1,3}$/.test(value)) ? 'none' : explain(value, { direct });
    found.push(reason ? { reason } : { value });
  }
  const subject = /(?:^|[\s、。])((?:(?!\p{ASCII})[^\s、。]){1,12})\s*が\s*$/u.exec(previous)?.[1];
  if (subject && /^\s*(?:です(?!か)|だ)/u.test(line) && !explain(subject))
    found.push({ value: subject });
  const stated =
    /(?:^|\s)([A-Za-z0-9]{4,})\s+(?:is|as|was)\s+(?:the|our|my|your|a|an)\s+(?:[\w-]+\s+){0,3}$/i.exec(
      previous,
    )?.[1];
  if (stated) found.push(explain(stated) ? { reason: 'prose' } : { value: stated });
  return found;
}

// タグの中だけに書かれた語。見出しやボタンの文言は説明として扱う。
function elements(line) {
  const found = [];
  const seen = new Set();
  for (const [, tag, text] of line.matchAll(
    /<([\w:-]+)[^<>]*>\s*(?:<!\[CDATA\[)?([^<>\]]+?)(?:\]\]>)?\s*<\//g,
  )) {
    if (seen.has(tag + text)) continue;
    seen.add(tag + text);
    const reason =
      markup.test(tag) && !/^\S*[\d]\S*$/.test(text) && /\s|\P{ASCII}/u.test(text)
        ? 'prose'
        : explain(text, { direct: !markup.test(tag) });
    if (!whole.test(text.trim())) found.push(reason ? { reason } : { value: text.trim() });
  }
  for (const [, value] of line.matchAll(/<[^<>]*\bvalue=["']([^"']+)["'][^<>]*>/g))
    found.push(explain(value, { direct: true }) ? { reason: 'mask' } : { value });
  return found;
}

// コマンドの行。引数の値と、語より前に置かれた echo の値を調べる。
function command(line) {
  if (
    !/^\s*(?:[$#>]\s+)?[a-z][\w.-]*\s/.test(line) ||
    !/\s--?[a-z]/i.test(line) ||
    /[(){};。、]|\s[=:]\s/.test(line)
  )
    return [];
  return line
    .trim()
    .split(/\s+/)
    .slice(1)
    .filter((item) => /^[A-Za-z0-9][^\s=]{3,}$/.test(item) && !nameOnly.test(item))
    .map((item) => (explain(item) ? { reason: 'key' } : { value: item }));
}
// URL の利用者名の位置だけに書かれた値。
function userinfo(line) {
  const value = /:\/\/([^\s/@:]+)@/.exec(line)?.[1];
  return !value ? [] : explain(value) ? [{ reason: 'key' }] : [{ value }];
}

// 次の行や直前の行に置かれた、値だけ、または欄の名前と値の組。
function cells(line, depth = 0) {
  const text = line.replace(/<\/?[\w:-]+(?:\s[^<>]*)?>/g, ' ').replace(/<!\[CDATA\[|\]\]>/g, ' ');
  if (/^\s*(?:$|[=~-]{3,}\s*$|`{3})/.test(text)) return [];
  if (/["'`]/.test(text)) return literals(text, -1);
  const pair = /^\s*(?:[-+*•→]\s+)*([^\s:：=]{0,40})\s*[:：=]\s*(.*?)[\s,;]*$/u.exec(text);
  if (pair) {
    const [, label, value] = pair;
    // 認証の節の中の key だけは、欄の名前ではなく値を持つ。
    const held = depth && /^key$/i.test(label) && !nameOnly.test(value);
    if (!value || (neutral.test(label) && !held)) return [{ reason: 'key' }];
    if (referenced(value, { spaced: true })) return [{ reason: 'reference' }];
    const reason = explain(value, { direct: !/\s/.test(value), label });
    return [reason ? { reason } : { value }];
  }
  const alone =
    /^\s*(?:[-+*•>→]\s*|\d+[.)]\s+)*([^\s,;(){}]+(?: [a-z]+){0,5})\s*[,;)\]}]*\s*$/u.exec(
      text,
    )?.[1];
  if (alone && !(depth && /[,;)\]}]\s*$/.test(text))) {
    const reason = explain(alone, { direct: true });
    return [reason ? { reason } : { value: alone }];
  }
  return [];
}

const comment = /^\s*(?:\/\/|#(?!\w)|\/\*|\*|--\s|<!--|;\s|%\s|REM\s)/i;
const opened =
  /^\s*(?:["'`*\])}」』:]*\s*)?(?:(?::=|[:=→]|=>)\s*(?:[|>][+-]?\d?|"{3}|'{3}|[[({]+|\\)?|[[({|-]?)\s*[*:：]*\s*(?:\/\/.*)?$/u;

// 次の行のうち、語と結び付くもの。入れ子は同じ字下げに戻るまで続ける。
function below(line, head, next) {
  const found = [];
  const indent = /^\s*/.exec(head)[0].length;
  const section = /^\s*\[[^\]]*$/.test(head) && /^s?\]\s*$/.test(line);
  const nested = section || /[:=]\s*[[({|>+-]*\s*$/.test(line);
  const heading =
    opened.test(line) ||
    section ||
    /^\s*(?:一覧|は?(?:次|以下)[^\n]*|[^\n]*[:：。])\s*$/u.test(line);
  const tagged =
    /<\/?[\w:-]+[^<>]*>\s*$/.test(line) &&
    !/<(?:input|label|button|option|h\d|th|a)\b/i.test(head + line);
  const noted = comment.test(head) || /\/\/|\s#\s|--\s/.test(head);
  if (!nested && !heading && !tagged && !noted) return found;
  // ${NAME} の中の語。値は差込記法の外にある。
  if (/\$\{[^}]*$/.test(head) && /^\}/.test(line)) return found;
  // コードの配列に並ぶ引用符のない語は、変数の参照になる。
  const code = /(?:const|let|var)\s+$/.test(head) && /[[{(]\s*$/.test(line);
  let count = 0;
  for (const text of next.split('\n')) {
    if (!text.trim()) continue;
    const depth = /^\s*/.exec(text)[0].length;
    if (nested && count && depth <= indent && !section) break;
    if (section && /^\s*\[/.test(text)) break;
    if (++count > (nested ? 20 : noted && !heading ? 2 : tagged ? 1 : 6)) break;
    if (noted && !heading) {
      found.push(...literals(text, -1));
      const bare = /^\s*(?:export\s+)?[\w.-]+=(\S+)\s*$/.exec(text)?.[1];
      if (bare && !/["'`(]/.test(bare)) found.push(...cells(text));
      continue;
    }
    if (!nested && !tagged && count > 1 && !/^\s*(?:[-*•]\s+)?[^\s]+(?:\s+\S+)?\s*$/.test(text))
      break;
    if (nameOnly.test(text) || (code && !/["'`]/.test(text))) continue;
    const two = /^\s*[\w.-]+\s+([\x21-\x7e]{3,})\s*$/.exec(text)?.[1];
    found.push(
      ...(two && !/[:=]/.test(text) && !nested ? cells(two) : cells(text, nested ? 1 : 0)),
    );
  }
  return found;
}

// {"value":"値","name":"語"} のように、同じ行で語より前にある値。
function leading(head) {
  const value =
    /["']?(?:\w*value|data|content|secret\w*)["']?\s*[:=]\s*["']([^"'\n]+)["']\s*,\s*["']?(?:name|key|id|field)["']?\s*[:=]\s*["']?$/i.exec(
      head,
    )?.[1];
  return !value ? [] : explain(value, { direct: true }) ? [{ reason: 'key' }] : [{ value }];
}

// 「value: 値」の次に「name: 語」がある一覧。
function above(head, previous) {
  const lines = previous
    .split('\n')
    .slice(0, -1)
    .filter((s) => s.trim())
    .slice(-3);
  if (!/^\s*(?:[-•]\s+)?["']?(?:name|key|id|field|type)["']?\s*[:=]\s*["']?[\w.-]*$/i.test(head))
    return /^\s*(?:↑|が|[(（])/u.test(head) ? cells(lines.at(-1) ?? '') : [];
  return lines.flatMap((line) => {
    const value =
      /^\s*(?:[-•{]\s*)*["']?(?:\w*value|data|content|text|secret\w*)["']?\s*[:=]\s*(.*?)[\s,;}]*$/i.exec(
        line,
      )?.[1];
    return value ? cells(value) : [];
  });
}

// 見出し行に語がある表と、語の右の欄。
function tables(head, own, line, next, previous) {
  head = head.trimStart();
  const row = head + own + line;
  if (row.length > 500 || /[{}()=<>]/.test(row)) return [];
  const mark = [/\|/, /\t/, /;/, /,/, / {2,}/].find((m) => m.test(row));
  if (!mark) return [];
  const found = [];
  const index = head.split(mark).length - 1;
  const size = row.split(mark).length;
  const add = (cell) => {
    const value = cell.trim().replace(/^["'`]|["'`]$/g, '');
    if (!value || /^:?-+:?$/.test(value)) return;
    const reason = explain(value, { direct: !/\s/.test(value) });
    found.push(reason ? { reason } : { value });
  };
  // 貼り付けた表では、見出しが値の下に来ることもある。
  const upperRow = previous.split('\n').at(-2)?.trimStart() ?? '';
  const upper = upperRow.split('\t');
  if (size > 1 && upper.length === size && row.includes('\t')) add(upper[index]);
  // 項目名と値が左右に並ぶ CSV。
  const beside = !head && /^,\s*([^,\s]+)\s*$/.exec(line)?.[1];
  if (beside && upperRow.split(',').length === 2) add(beside);
  const rows = next.split('\n').slice(0, 200);
  if (rows[0]?.trimStart().split(mark).length === size && size > 1 && !/[,;]\s*$/.test(row))
    for (const text of rows) {
      const list = text.trimStart().split(mark);
      // 値の末尾の = は、コードの代入とは区別する。
      if (list.length !== size || /[{}()<>]|\s=|=[\s"']/.test(text.trimEnd())) break;
      add(list[index]);
    }
  return found;
}

// 構造が分からない文では、同じ行にある説明できない語をすべて候補とみなす。
// コードの行は変数名が並ぶため対象にしない。直接書かれた文字列は literals が調べる。
const statement =
  /[;{}(,]\s*$|=>|[\w$]\([^)]*\)?|^\s*(?:import|export|const|let|var|def|func|fn|function|return|if|for|while|class|type|interface|public|private|protected|static|SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER)\b|<\/?[a-z][^<>]*>|^\s*[.#@][\w-]+(?!.*[^\x20-\x7e])/i;
// 英語の文の中で、値が置かれやすい位置の直前にある語。
const introducing = new RegExp(
  '(?:\\b(?:is|was|are|be|been|use|using|called|named|equals)|' + names + ')s?["\'`(]*\\s*$',
  'iu',
);
// 年、番号、単位の付いた数を除く、4桁以上の数字。
function numeric(token, near, index, own) {
  return (
    /^\d{4,}$/.test(token) &&
    // 年は、年と分かる書き方だけを除く。
    !(
      /^(?:19|20)\d\d$/.test(token) &&
      /(?:\b(?:in|since|by|until|from|of|and|copyright|\(c\))|©|[A-Z][a-z]+|\d[-/])\s*$/.test(
        near.slice(0, index),
      )
    ) &&
    !measured(own) &&
    !unit.test(near.slice(index + token.length)) &&
    !/(?:[#:.-]|\b(?:RFC|ISO|CWE|CVE|SP|port|line|status|HTTP)|ポート|番号|行|エラー)\s*$/iu.test(
      near.slice(0, index),
    )
  );
}
// これらの後ろは動詞や名詞も続くため、文や句が終わる語だけを候補にする。
const joining = /\b(?:to|as|with|and|or)\s+["'`(]*$/i;
const closing = /^["'`)]*(?:\s*$|[.,;]|\s+(?:and|or|for|then|on|in|if|when)\b)/i;
function unexplained(head, own, line) {
  const row = head + own + line;
  // 日本語でも英数字でもない文字の語（キリル文字など）。
  const foreign =
    /[^\p{ASCII}\P{L}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]{3,}/u.exec(row)?.[0];
  const found = foreign ? [{ value: foreign }] : [];
  if (statement.test(row) || /^\s*[|]|["'][~^]\d+\.\d/.test(row)) return found;
  const from = Math.max(0, head.length - 120);
  const near = row
    .slice(from, head.length + own.length + 120)
    .replace(/\$\{\{[^{}]*\}\}|\$\{[\w.]*\}/g, (part) => ' '.repeat(part.length));
  const plain = near.match(/(?<![\w-])[A-Za-z][a-z']*(?![\w-])/g) ?? [];
  const sentence = plain.length > 5 && plain.filter(familiar).length * 5 > plain.length * 3;
  for (const { 0: token, index } of near.matchAll(/[A-Za-z0-9][A-Za-z0-9@!$%^&*+#\\._/:-]{3,}/g)) {
    if (/^[\d.,:/-]+$/.test(token) && !numeric(token, near, index, own)) continue;
    // password/値 のように、語の直後だけにある1段の場所は値かもしれない。
    const direct = new RegExp('^(?:' + names + ')/[\\w-]+(?:\\.\\w{5,})?$', 'iu').test(token);
    if ((!direct && located.test(token)) || version.test(token) || product.test(token)) continue;
    // 欄の名前（contents:、autocomplete=）、参照、ホスト名。
    if (/:$/.test(token) || near[index + token.length] === '=') continue;
    if (/^(?:self|this|os|process|request)\.[\w.]+$|\.(?:io|com|org|net|dev|test)$/.test(token))
      continue;
    // 文の中の英単語は、値が置かれやすい位置にあるときだけ候補にする。
    const before = near.slice(0, index);
    if (
      sentence &&
      /^[A-Z]?[a-z]+[.!]?$/.test(token) &&
      !introducing.test(before) &&
      !(joining.test(before) && closing.test(near.slice(index + token.replace(/[.!]$/, '').length)))
    )
      continue;
    const rest = token.replace(new RegExp(names, 'giu'), ' ').replace(/[.:!]+$/, '');
    if (rest.split(/[^A-Za-z0-9]+/).some((part) => part.length > 3 && !explain(part)))
      found.push({ value: token });
  }
  return found;
}

// 語から離れた場所でも、文字種が混在する値は前5行・後10行まで確認する。
function distant(text, strong) {
  for (const [, , value] of text.matchAll(
    /(["'`>=:\s]|^)([A-Za-z0-9][A-Za-z0-9!@#$%^&*+_-]{5,})(?=["'`<\s,;)]|$)/gm,
  ))
    if (strong(value) && !explain(value)) return { value };
}

// 文字種から値かもしれない文字列の位置を、語と同じ行、前後の行、表の欄から集める。
const isValue = (run, near, index, own) =>
  (doubtful(run) && !(/^\+?\d[\d.()-]*$/.test(run) && headed.test(near.slice(0, index)))) ||
  numeric(run, near, index, own);
// 電話番号、版、規格などの見出しが付いた数字の並び。
const headed =
  /(?:電話|携帯|内線|FAX|TEL|phone|郵便|〒|バージョン|version|\bver\.?|版|規格|JIS|ISO|RFC|NIST)(?:番号)?\s*(?:は|[:：])?\s*$/iu;
function sameLine(row, own, after) {
  // URL の中で、語の後ろに続く場所。
  const path = /^\/[^\s"'`<>]+/.exec(row.slice(after))?.[0];
  const placed = path
    ? [...path.matchAll(/[^/?#&=]+/g)]
        .filter(({ 0: part }) => doubtful(part))
        .map(({ 0: part, index }) => [after + index, after + index + part.length])
    : [];
  if (placed.length || statement.test(row)) return placed;
  const text = row.replace(/\$\{\{[^{}]*\}\}|\$\{[\w.]*\}/g, (part) => ' '.repeat(part.length));
  return runs(text)
    .map(({ run, index }) => ({ run: run.replace(/[.,:!?]+$/, ''), index }))
    .filter(({ run, index }) => isValue(run, text, index, own))
    .map(({ run, index }) => [index, index + run.length]);
}
// 前後の行は、表の欄、または文の途中を含むすべての語を調べる。行の最後の語は、区切りのある名前も候補にする。
function units(text) {
  const found = [];
  const add = (run, index, label = '') => {
    if ((neutral.test(label) || measured(label)) && !nameOnly.test(label)) return;
    for (const part of runs(run))
      if (
        isValue(part.run.replace(/[.,:!?]+$/, ''), text.slice(0, index), index, label) ||
        (/[A-Za-z][-_.]|[-_][A-Za-z]/.test(part.run) &&
          !/^[[(]/.test(run.slice(part.index + part.run.length)) &&
          !explain(part.run, { direct: true }))
      )
        found.push([index + part.index, index + part.index + part.run.length]);
  };
  if (/^\s*\|?.*\|/.test(text)) {
    for (const { 1: cell, index } of text.matchAll(/(?<=\||^)\s*([^|\s]+)\s*(?=\||$)/g))
      add(cell, text.indexOf(cell, index));
    return found;
  }
  if (statement.test(text)) return found;
  for (const { run, index } of runs(text)) {
    const value = run.replace(/[.,:!?]+$/, '');
    const label = /([\w-]+)["']?\s*[:：=→]\s*["']?$/u.exec(text.slice(0, index))?.[1] ?? '';
    if ((neutral.test(label) || measured(label)) && !nameOnly.test(label)) continue;
    if (isValue(value, text, index, label)) found.push([index, index + run.length]);
  }
  const last = /^(.*?)([^\s:：=→]+)\s*$/u.exec(text);
  if (last) add(last[2], last[1].length, /([\w-]+)["']?\s*[:：=→]\s*["']?$/u.exec(last[1])?.[1]);
  return found;
}
function otherLines(text, from, limit) {
  const found = [];
  let at = from;
  let count = 0;
  let rows = 0;
  for (const line of text.split('\n')) {
    // 表は行数に数えず、続く限り調べる。
    const table = /^\s*\|.*\|\s*$/.test(line);
    if (line.trim() && !(table ? rows++ > 200 : ++count > limit))
      found.push(...units(line).map(([start, end]) => [at + start, at + end]));
    else if (line.trim()) break;
    at += line.length + 1;
  }
  return found;
}

// 候補の文字列を、語の後ろ、なければ前から探す。
function locate(text, value, index, end) {
  let at = text.slice(end, end + 4400).indexOf(value);
  if (at >= 0) return [end + at, end + at + value.length];
  const from = Math.max(0, index - 600);
  at = text.slice(from, end).lastIndexOf(value);
  // 表記を整えた候補は元の文字列にそのままはない。最初の語だけで探し直す。
  if (at < 0) {
    const [part] = value.match(/[^\s]+/g) ?? [];
    return part && part !== value ? locate(text, part, index, end) : [index, end];
  }
  return [from + at, from + at + value.length];
}

// 値の可能性が残る候補を、本文中の [開始, 終了] の一覧で返す。なければ reason に通過の理由を入れる。
export function linked({ text, index, name, strong, known = [] }) {
  const start = text.lastIndexOf('\n', index - 1) + 1;
  const from = Math.max(start, index - 200);
  const end = index + name.length;
  const [tail] = /^[\w$-]*/.exec(text.slice(end, end + 80));
  const eol = text.indexOf('\n', end);
  const stop = Math.min(eol < 0 ? text.length : eol, end + 400);
  const line = text.slice(end + tail.length, stop);
  const [before] = /[\w$-]*$/.exec(text.slice(from, index));
  const head = text.slice(from, index - before.length);
  const own = before + name + tail;
  const next = eol < 0 ? '' : text.slice(eol + 1, eol + 4000);
  const previous = text.slice(Math.max(0, start - 400), index - before.length);
  const inside = before + tail;
  const found = [
    ...separated(line, own, head),
    ...literals(head + own + line, head.length + 1),
    ...adjacent(line, head, own),
    ...decided(line, head, own),
    ...command(head + own + line),
    ...userinfo(head + own + line),
    ...leading(head),
    ...elements(head + own + line),
    ...tables(head, own, line, next, previous),
    ...below(line, head, next),
    ...above(head, previous),
    ...unexplained(head, own, line),
  ];
  if (/[A-Z]*\d[A-Z\d]{6,}|[A-Z\d]{6,}\d/.test(tail) && !product.test(tail))
    found.push({ value: tail });
  const around = [
    previous.split('\n').slice(-6, -1).join('\n'),
    next.split('\n').slice(0, 10).join('\n'),
  ];
  for (const part of around) {
    const far = distant(part, strong);
    if (far) found.push(far);
  }
  const values = [...known, ...found.flatMap(({ value }) => value ?? [])].filter(Boolean);
  const upper = text.slice(Math.max(0, start - 400), start);
  const above5 = upper.split('\n').slice(-6).join('\n');
  const spans = [
    ...[...new Set(values)].map((value) => locate(text, value, index, end)),
    ...sameLine(head + own + line, own, head.length + own.length).map(([a, b]) => [
      from + a,
      from + b,
    ]),
    ...(/\|/.test(head + line) ? [] : otherLines(next, eol + 1, 10)),
    ...otherLines(above5, start - above5.length, 5),
  ];
  return { spans, reason: found.find((item) => item.reason !== 'none')?.reason ?? 'none', inside };
}
