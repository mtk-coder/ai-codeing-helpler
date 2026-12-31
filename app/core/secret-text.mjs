// 認証に関する語だけなら通し、語に値が続く場合を検出する。判断できない値は拒否側に倒す。
const names =
  'password|passwd|secret|token|api[_. -]?key|authorization|cookie|private[_. -]?key|credentials?|パスワード|秘密鍵|認証情報';
const japanese = '|シークレット|アクセスキー|トークン|暗証番号|合言葉';
const nameOnly = new RegExp(names, 'iu');
const terms =
  /^(?:argon2(?:id?|d)?|bcrypt|scrypt|pbkdf2|md5|sha-?\d+(?:-\d+)?|hmac(?:-?sha-?\d+)?|[hrep]s\d{3}|aes(?:-?\d+)?(?:-?(?:gcm|cbc|ctr))?|ed25519|x25519|rsa(?:-?\d+)?|oauth-?\d(?:\.\d)?|base(?:32|64)(?:url)?|utf-?8|http\/?\d(?:\.\d)?|tls\d?(?:v?\d(?:\.\d)?)?|(?:cve|cwe|rfc|iso|asvs|sp)-?[\d.:-]+|\d{4}-\d\d-\d\d)$/i;
const words =
  /^(?:null|undefined|true|false|none|nil|string|number|boolean|bool|str|bytes|any|unknown|void|never|object|required|optional|missing|empty|invalid|valid|expired|incorrect|wrong|hashed|encrypted|stored|httponly|secure|samesite)$/i;
const roots =
  /^(?:req|request|res|response|ctx|context|this|self|process|os|env|config|settings|options|opts|params|body|input|user|account|session|data|props|state|form|event|args|headers|credentials|crypto|bcrypt|argon|jwt)$/;
const descriptive =
  /^[_-]?(?:name|field|type|label|param|header|column|error|message|path|policy|min|max|length|expir)[\w-]*$/i;

// 英字と数字・記号が混在する値、または長い数字。方式名や規格番号は値とみなさない。
function mixed(raw) {
  const value = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9!@#$%^&*]+$/g, '');
  if (value.length < 6 || terms.test(value)) return false;
  return /^\d+$/.test(value) || (/[A-Za-z]/.test(value) && /[\d!@#$%^&*]/.test(value));
}

// 伏せ字、差込記法、英数字を含まない説明文。
function placeholder(value) {
  const rest = value
    .split(/\$\{[^}]*\}|<[^<>]*>|\{\{[^}]*\}\}/)
    .join('')
    .trim();
  return /^(?:bearer|basic|[*x.…]*)$/i.test(rest) || !/[A-Za-z0-9]{3}|\d/.test(rest);
}

function quoted(text) {
  const open = /^["'`「『]/.exec(text)?.[0];
  if (!open) return;
  const close = { '「': '」', '『': '』' }[open] ?? open;
  const end = text.indexOf(close, 1);
  return end < 0 ? text.slice(1) : text.slice(1, end);
}

// 呼び出しや参照の行に、既定値などとして埋め込まれた値がないかを調べる。
function embedded(text) {
  for (const [, value] of text.matchAll(/["'`]([^"'`\n]*)["'`]/g))
    if (mixed(value) && !placeholder(value)) return true;
  const environment = /^(?:os\.|process\.)?(?:getenv|env\w*(?:\.get)?|environ\.get)\s*\(/i.test(
    text,
  );
  const fallback = environment
    ? /(?:\|\||\?\?|\bor\b|,)\s*["'`]([^"'`\n]*)["'`]/g
    : /(?:\|\||\?\?|\bor\b)\s*["'`]([^"'`\n]*)["'`]/g;
  for (const [, value] of text.matchAll(fallback)) if (!placeholder(value)) return true;
  return false;
}

function assigned(text, key, tail, operator) {
  const value = text.replace(/^(?:(?:await|new|typeof|return)\s+|[!([]\s*)+/, '');
  const literal = quoted(value);
  if (literal !== undefined) {
    if (placeholder(literal)) return embedded(value.slice(literal.length + 2));
    return !descriptive.test(tail) || mixed(literal);
  }
  if (/^\P{ASCII}/u.test(value)) return first(value);
  if (/^(?:\$\{|\$[A-Za-z_]\w*\b(?!\$)|<[^<>]*>|[{}[\]();,|&"'`]|\*{3,}|\.{3})/.test(value))
    return embedded(value);
  if (/^(?:bearer|basic)\s*(?:[<$"'`{]|\.{3}|\P{ASCII}|$)/iu.test(value)) return embedded(value);
  const [word] = /^[\w$.?-]*/.exec(value);
  const rest = value.slice(word.length);
  if (/^\d+$/.test(word)) return word.length >= 3 && tail !== 's' && !descriptive.test(tail);
  if (words.test(word) || /^x{3,}$/i.test(word) || terms.test(word)) return embedded(rest);
  // 比較と関数の本体は値を渡さない。直接書かれた値だけを拒否する。
  if (/^(?:[=!]==?)$/.test(operator)) return mixed(word) || embedded(rest);
  if (/^[A-Za-z_$]+(?:\??\.[A-Za-z_$]+)*$/.test(word)) {
    if (/^(?:\(|\[)/.test(rest) || (/^[A-Z]/.test(word) && rest.startsWith('<')))
      return embedded(value);
    const parts = word.split(/\??\./);
    if (parts.length > 1)
      return !(roots.test(parts[0]) || nameOnly.test(parts[0])) || embedded(value);
    // 変数を渡すコードだけを許す。設定ファイルや接続文字列の裸の値は拒否する。
    if (operator === '=>') return embedded(rest);
    if (
      /^\s*[,;)}\]]/.test(rest) &&
      nameOnly.test(word) &&
      (word === key || /[a-z][A-Z]|_/.test(word))
    )
      return embedded(rest);
  }
  return true;
}

// 区切りなしで続く値。日本語の助詞、引用符、be 動詞をまたいで最初の語だけを見る。
function first(text) {
  const attribute = /^["'][^<>\n]*?\bvalue=["']([^"']+)/.exec(text);
  if (attribute) return !placeholder(attribute[1]);
  const match =
    /^(?:[\s"'`|-]|\P{ASCII}){0,16}(?:(?:is|was|are|equals|value|to)\s+["'`]?)?([\x21-\x7e]+)/u.exec(
      text,
    );
  if (
    match &&
    !/^["']\s/.test(text) &&
    !/^[\w$.]+[([=]/.test(match[1]) &&
    mixed(match[1].replace(/^[^A-Za-z0-9]+/, '').split(/["'`,;)\]}]/)[0])
  )
    return true;
  const stated =
    /^(?:\s*は\s*|\s+is\s+)[「『"'`]?([A-Za-z]{4,})[」』"'`]?\s*(?:です|だ|。|\.(?:\s|$)|$)/iu.exec(
      text,
    )?.[1];
  return !!stated && !words.test(stated) && !terms.test(stated) && !nameOnly.test(stated);
}

// 値だけが次の行にある代入、環境変数の一覧の value 欄、XML の要素。
function detached(after, key, tail) {
  const [, next] = /^\s*([^\n]*)/.exec(after);
  return /^\S+$/.test(next.trim()) && assigned(next.trim(), key, tail, '=');
}
function paired(text, before, key, tail) {
  const value = /^["']?\s*,?\s*["']?value["']?\s*[:=]\s*([^\n]+)/i.exec(text)?.[1];
  if (value) return assigned(value, key, tail, '=');
  const element = before === '<' ? /^>\s*([^<]+)<\//.exec(text)?.[1] : undefined;
  return element !== undefined && !placeholder(element);
}

export function hasCredentialValue(input, extended = false) {
  // JSON の中に入った引用符と改行も、元の文字として調べる。
  const text = input.replace(/\\+(["'`])/g, '$1').replace(/\\+[nr]/g, '\n');
  const pattern = new RegExp(names + (extended ? japanese : ''), 'giu');
  for (const match of text.matchAll(pattern)) {
    const end = match.index + match[0].length;
    const window = text.slice(end, end + 400);
    const [tail] = /^[\w$-]*/.exec(window);
    const [before] = /[\w$-]*$/.exec(text.slice(Math.max(0, match.index - 64), match.index));
    const after = window.slice(tail.length);
    const key = (before + match[0] + tail).replace(/^-+/, '');
    const separator =
      /^["'`\])}」』>*?!]*[ \t\u3000]*(===?|!==?|=>|->|\?\?=|\|\|=|[:=：＝]|%3D)[ \t\u3000]*/iu.exec(
        after,
      );
    if (separator) {
      const value = after.slice(separator[0].length);
      const line = value.split('\n')[0].trimEnd();
      if (line ? assigned(line, key, tail, separator[1]) : detached(value, key, tail)) return true;
    } else if (
      first(after.split('\n')[0]) ||
      paired(after, text[match.index - before.length - 1], key, tail) ||
      (before.startsWith('--') && /^[ \t]+["']?[A-Za-z0-9]/.test(after))
    )
      return true;
  }
  return false;
}
