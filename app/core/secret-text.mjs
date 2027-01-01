import {
  algorithm,
  explain,
  linked,
  measured,
  nameOnly,
  names,
  product,
  words,
} from './secret-reasons.mjs';

// 認証に関する語だけなら通し、語の近くにある値を「停止」「送信前に確認」「通過」に分ける。
// 英字と数字・記号が混在する値は停止し、英字だけなど機械的に判断できない値は確認を求める。
// 数字を含むが値ではない、方式名・規格・文字の範囲。
const known =
  /argon2(?:id?|d)?|pbkdf2|md5|sha-?\d{1,3}(?:-\d{3})?|[hrep]s\d{3}|aes-?\d{3}|ed25519|x25519|p-?256|secp\d+[kr]1|x\.?509|oauth-?2?|base-?(?:32|58|64)|utf-?(?:8|16)|http\/?[123]|tls\d|e2e|i18n|l10n|a11y|es20\d\d|ipv[46]|h264|v\d+(?:alpha|beta)\d*|2fa|\d-\d|a-z|(?:cve|cwe|rfc|iso|asvs|sp)-?[\d.:-]+/gi;
const roots =
  /^(?:req|request|res|response|ctx|context|this|self|process|os|env|config|settings|options|opts|params|body|input|user|account|session|data|props|state|form|event|args|headers|credentials|crypto|bcrypt|argon|jwt)$/;
const descriptive =
  /^[_-]?(?:name|field|type|label|param|header|column|error|message|path|policy|min|max|length|expir|regex|pattern)[\w-]*$/i;
// 英文で認証の語に続きやすい語。ここにない英字だけの語は、値かどうかを利用者に確認する。
const followers = new RegExp(
  '^(?:' +
    [
      'the a an and or not no of for to in on at as by with without from into via per if when while until before after',
      'than that this it its is are was were be been has have had can cannot could must should shall will would may might',
      'does do did only also then again once here there your user users our new old same first last next too very still',
      'never always across between during inside outside over under using fixed both each every all any more less because',
      'so but who which what where how instead key keys value values field fields form page screen input inputs box name',
      'names type types text string strings data file files path url link email mail login logout signin auth oauth reset',
      'change changes update refresh rotate revoke check checks test tests policy policies rule rules length strength format',
      'hash hashes salt header headers scheme store storage vault service server client endpoint middleware session sessions',
      'scope scopes claim claims payload bucket limit limits count usage budget errors failure leak leaks theft expiry logic',
      'flow flows code bug issue history entry prompt dialog util utils grant audience column table param params variable',
      'variables attribute attributes bearer basic access admin guest protected security safe spec request requests response',
      'responses array list index model class module cache guard gate banner jar verify compare match matches mismatch side',
      'based free like unless review scan setup config default defaults support feature sent kept lost gets looks see use',
      'used uses write read reads log logs audit entropy maximum minimum characters chars digits bits days minutes hours',
      'seconds expires works fails exists contains returns remains needs requires appears goes plain plaintext json yaml',
      'html https visible public private internal external primary unique',
    ]
      .join(' ')
      .replaceAll(' ', '|') +
    ')$',
  'i',
);
const inflected =
  /(?:ing|ed|tion|sion|ment|ness|able|ible|ize|ly|ity|er|ers|or|ors|ance|ence|ize[ds])$/i;
const unit = /^\s*(?:文字|桁|bits?\b|bytes?\b|char|秒|分|時間|日|件|個|回|年|%)/i;

const PASS = { level: 0 };
const STOP = { level: 2 };
const ask = (value) => ({ level: 1, value });
const highest = (...results) => results.reduce((a, b) => (b.level > a.level ? b : a), PASS);

// 2: 文字種が何度も切り替わる、または記号が混在する値。
// 1: 末尾だけ数字など、識別子と区別できない値。
function strength(raw) {
  const value = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
  if (value.length < 6 || !/[A-Za-z]/.test(value)) return 0;
  const rest = value.replace(known, '');
  if (!/\d/.test(rest) || /^\d+[a-z]{1,7}$/i.test(rest)) return 0;
  if (/^\d{4}-\d\d-\d\dT[\d:.]*Z?$/i.test(value)) return 0;
  if (/[A-Za-z0-9][!@#$%^&*]+[A-Za-z0-9]/.test(rest)) return 2;
  // 先頭が小文字の camelCase（例 user2Id）は変数名の可能性がある。
  if (/^[a-z]{2,}\d[A-Z][a-z]+(?:[A-Z][a-z]+)*$/.test(rest)) return 1;
  let trailing = 0;
  for (const part of rest.split(/[^A-Za-z0-9]+/)) {
    const turns = part.match(/[A-Za-z](?=\d)|\d(?=[A-Za-z])/g)?.length ?? 0;
    if (turns > 1) return 2;
    if (turns) trailing = 1;
  }
  return trailing;
}
// 語に直接続く値の判定。数字だけの長い値と、記号が混在する値も含める。
function mixed(raw) {
  const value = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9!@#$%^&*]+$/g, '');
  if (
    value.length < 6 ||
    algorithm.test(value) ||
    product.test(value) ||
    /^\d{4}-\d\d-\d\d$/.test(value)
  )
    return false;
  return (
    /^\d+$/.test(value) ||
    strength(value) > 0 ||
    (/[A-Za-z]/.test(value) && /[!@#$%^&*]/.test(value))
  );
}

// 伏せ字、差込記法、英数字を含まない説明文。
function placeholder(value) {
  const rest = value
    .split(/\$\{[^}]*\}|<[^<>]*>|\{\{[^}]*\}\}/)
    .join('')
    .trim();
  if (/^(?:bearer|basic|[*x.…•_\s-]*)$/i.test(rest)) return true;
  // f"Bearer {token}" と your-api-key-here。
  if (/^(?:bearer|basic)\s+\{[a-z_.]+\}$/i.test(rest) && nameOnly.test(rest)) return true;
  if (/^your(?:[-_ ][a-z]+)+$/i.test(rest) && nameOnly.test(rest)) return true;
  // 短い区切りの続く記号入りの値（例 p@s-s!w）は伏せ字ではない。
  if (!/\s/.test(rest) && /[!@#$%^&*]/.test(rest) && rest.match(/[A-Za-z]/g)?.length > 1)
    return false;
  return !/[A-Za-z0-9]{3}|\d/.test(rest);
}

function quoted(text) {
  const open = /^(?:"""|'''|["'`「『])/.exec(text)?.[0];
  if (!open) return;
  const close = { '「': '」', '『': '』' }[open] ?? open;
  const end = text.indexOf(close, open.length);
  return end < 0 ? text.slice(open.length) : text.slice(open.length, end);
}
// 文字列で書かれた値。混在する値は停止し、英字だけで語や識別子といえないものは確認する。
function literalLevel(value) {
  if (placeholder(value)) return PASS;
  if (mixed(value)) return STOP;
  if (!/^[A-Za-z0-9!@#$%^&*+=]{4,}$/.test(value) || nameOnly.test(value)) return PASS;
  if (words.test(value) || algorithm.test(value) || followers.test(value)) return PASS;
  return ask(value);
}

const settingCall =
  /^(?:[\w$]+\.)*(?:getenv|env\w*(?:\.(?:get|fetch))?|environ\.get|config|getProperty|getOrDefault|setting|option)\s*\(/i;
const wrapper =
  /^(?:new\s+)?(?:String|Some|Buffer\.from|SecretStr|decode|atob|b64decode)\s*\(\s*["'`]([^"'`\n]+)["'`]/;
// 呼び出しや参照の行に、既定値などとして埋め込まれた値がないかを調べる。
function embedded(text) {
  for (const [, value] of text.matchAll(/["'`]([^"'`\n]*)["'`]/g))
    if (mixed(value) && !placeholder(value)) return STOP;
  const fallback = settingCall.test(text)
    ? /(?:\|\||\?\?|\bor\b|,)\s*["'`]([^"'`\n]*)["'`]/g
    : /(?:\|\||\?\?|\bor\b)\s*["'`]([^"'`\n]*)["'`]/g;
  for (const [, value] of text.matchAll(fallback)) if (!placeholder(value)) return STOP;
  const wrapped = wrapper.exec(text)?.[1];
  return wrapped ? literalLevel(wrapped) : PASS;
}

// package.json の依存。認証の語を含むパッケージ名と、版の組だけを許す。
const version = /^(?:[~^]?\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)[.\d]*)?|workspace:[*^~]|latest)$/;

// spaced はコードの代入、member は self.password のような参照、declared は変数宣言を表す。
function assigned(text, key, tail, operator, { spaced, member, declared } = {}) {
  const value = text
    .replace(/^\/\*[^*\n]*\*\/\s*/, '')
    .replace(/^(?:(?:await|typeof|return|new(?!\s+String\b))\s+|[!([]\s*)+/, '')
    .replace(/^[bfru]{1,2}(?=["'])/i, '')
    // YAML のアンカーと型指定の後ろに実際の値が続く。
    .replace(/^(?:&\w+|!!?\w+)\s+(?=\S)/, '');
  if (!value) return PASS;
  const literal = quoted(value);
  if (literal !== undefined) {
    if (/^credentials$/i.test(key) && /^(?:include|same-origin|omit)$/.test(literal)) return PASS;
    if (operator === ':' && /cookie|token/i.test(key) && version.test(literal)) return PASS;
    // Cookie の属性と、差込記法で渡す値。
    const attributes =
      /;\s*(?:path|domain|expires|max-age|samesite|secure|httponly)\b(?:=[^;]*)?/gi;
    if (/cookie/i.test(key) && /^[\w-]+=\$\{[\w.]+\}$/.test(literal.replace(attributes, '')))
      return PASS;
    if (placeholder(literal)) return embedded(value.slice(literal.length + 2));
    return !descriptive.test(tail) || mixed(literal) ? STOP : PASS;
  }
  if (/^\P{ASCII}/u.test(value)) return first(value);
  if (/^your/i.test(value) && placeholder(value.replace(/\s+#.*$/, ''))) return PASS;
  // GitHub Actions の権限、正規表現、色、問い合わせのない URL。
  if (/^id-token$/i.test(key) && /^(?:write|read|none)\s*$/.test(value)) return PASS;
  if (/^_?re$/i.test(tail) && /^\/[^\n]*[\\^$[(+*]/.test(value)) return PASS;
  if (/colou?r/i.test(key) && /^#[\da-f]{3,8}\s*;?\s*$/i.test(value)) return PASS;
  if (
    /^_?(?:url|uri|endpoint)$/i.test(tail) &&
    /^https?:\/\/[\w.-]+(?::\d+)?(?:\/[\w./-]*)?$/.test(value)
  )
    return strength(value.replace(/^https?:\/\/|\//g, ' ')) === 2 ? STOP : PASS;
  if (/^(?:[a-z_]+::)+[a-z_]+\(/i.test(value)) return embedded(value);
  // passwordRegex = /…/ のような正規表現。
  if (descriptive.test(tail) && value.startsWith('/') && /[\\^$[(]/.test(value)) return PASS;
  const nested =
    /^\{\s*["']?(?:value|default|data|id|text|content|raw|plain\w*)["']?\s*:\s*(.+)/i.exec(value);
  if (nested) return assigned(nested[1], key, tail, ':');
  if (/^(?:\$\{|\$[A-Za-z_]\w*\b(?!\$)|<[^<>]*>|[{}[\]();,|&"'`]|\*{3,}|\.{3})/.test(value))
    return embedded(value);
  if (/^(?:bearer|basic)\s*(?:[<$"'`{]|\.{3}|\P{ASCII}|$)/iu.test(value)) return embedded(value);
  const [word] = /^[\w$.?-]*/.exec(value);
  const rest = value.slice(word.length);
  if (/^\d+$/.test(word)) {
    if (tail === 's') return /token/i.test(key) || word.length < 6 ? PASS : STOP;
    return word.length >= 3 && !descriptive.test(tail) && !measured(key) && !unit.test(rest)
      ? STOP
      : PASS;
  }
  // 型注釈の後ろにある初期値。
  const initial = /^[\w$.<>|?[\] ]{1,60}?\s*=(?![=>])\s*(\S.*)/.exec(value)?.[1];
  if (operator === ':' && initial) return assigned(initial, key, tail, '=', { spaced: true });
  if (words.test(word) || /^x{3,}$/i.test(word) || algorithm.test(word)) {
    if (!/cookie/i.test(key) || operator !== ':') return embedded(rest);
    // Cookie の属性の後ろに並ぶ名前と値。
    for (const [, name, item] of rest.matchAll(/;\s*([\w-]+)=([^;\s"'`]+)/g))
      if (!/^(?:path|domain|expires|max-age|samesite|priority)$/i.test(name))
        return assigned(item, key, '', '=');
    return PASS;
  }
  // 比較は値を渡さない。直接書かれた値だけを拒否する。
  if (/^[=!]==?$/.test(operator)) return mixed(word) ? STOP : embedded(rest);
  if (/^[A-Za-z_$]+(?:\??\.[A-Za-z_$]+)*$/.test(word)) {
    if (/^(?:\(|\[)/.test(rest) || (/^[A-Z]/.test(word) && rest.startsWith('<')))
      return embedded(value);
    const code = spaced || operator === ':';
    const parts = word.split(/\??\./);
    if (parts.length > 1) {
      if (!roots.test(parts[0]) && !nameOnly.test(parts[0])) return STOP;
      return code || nameOnly.test(parts.at(-1)) ? embedded(value) : ask(word);
    }
    if (operator === '=>') return embedded(rest);
    // const などの宣言では、引用符のない英字だけの右辺は値ではなく変数の名前になる。
    if (declared && /^\s*(?:;|$)/.test(rest)) return PASS;
    // 変数を渡すコードだけを許す。設定ファイルや接続文字列の裸の値は拒否する。
    const named = nameOnly.test(word) && (word === key || /[a-z][A-Z]|_/.test(word));
    if (named && code && /^\s*[,;)}\]]/.test(rest)) return embedded(rest);
    if (named && word === key && member && !rest.trim()) return PASS;
    const phrase = operator === ':' && /^[A-Za-z']+(?: [A-Za-z']+){2,}/.exec(value)?.[0];
    // 説明文は通し、語の羅列は合言葉の可能性があるため確認する。
    if (phrase)
      return /\b(?:the|a|an|your|must|is|are|to|for|of|with)\b/i.test(phrase) ? PASS : ask(phrase);
  }
  return STOP;
}

// 区切りなしで続く値。日本語の助詞、引用符、be 動詞をまたいで最初の語だけを見る。
function first(text) {
  const attribute = /^["'][^<>\n]*?\bvalue=["']([^"']+)/.exec(text);
  if (attribute) return placeholder(attribute[1]) ? PASS : STOP;
  // define("PASSWORD", "値") のような、名前と値の引数。
  const pair = /^["'`]\s*,\s*["'`]([^"'`\n]+)["'`]\s*\)/.exec(text);
  if (pair) return literalLevel(pair[1]);
  const match =
    /^((?:[\s"'`|-]|\P{ASCII}){0,16}(?:(?:is|was|are|equals|value|to)\s+["'`]?)?)([\x21-\x7e]+)/u.exec(
      text,
    );
  if (!match || /^["']\s/.test(text) || /^[\w$.]+[([=]/.test(match[2])) return PASS;
  const [, lead, run] = match;
  const raw = run.replace(/^[^A-Za-z0-9]+/, '').split(/["'`,;)\]}]/)[0];
  if (mixed(raw)) return STOP;
  const stated =
    /^(?:\s*は\s*|\s+is\s+)[「『"'`]?([A-Za-z]{4,})[」』"'`]?\s*(?:です|だ|。|\.(?:\s|$)|$)/iu.exec(
      text,
    )?.[1];
  if (stated && ![words, algorithm, nameOnly, followers].some((list) => list.test(stated)))
    return STOP;
  return doubtful(lead, raw, text.slice(lead.length + run.indexOf(raw) + raw.length));
}
// 英字だけ、または短い値。通常の文と区別できないため、値らしい位置にある場合だけ確認する。
function doubtful(lead, raw, rest) {
  const value = raw.replace(/[.:]+$/, '');
  if (
    !/^(?:[\s"'`「『:]|は|が|を|(?:is|was|are|equals|value|to)\s)+$/iu.test(lead) ||
    unit.test(rest)
  )
    return PASS;
  // 「401 を返す」「200 と Cookie を返す」の応答番号。
  if (/^[1-5]\d\d$/.test(value) && /返/.test(rest)) return PASS;
  if (/^\d{3,5}$/.test(value)) return ask(value);
  if (words.test(value) || algorithm.test(value) || nameOnly.test(value)) return PASS;
  if (/^[A-Za-z0-9]{4,5}$/.test(value) && /\d/.test(value))
    return value.replace(known, '') === value && !/^\d+[a-z]+$/i.test(value) ? ask(value) : PASS;
  if (!/^[A-Za-z]{5,}$/.test(value) || followers.test(value)) return PASS;
  const phrase = /^(?: [a-z]{3,}){3,}\s*$/.exec(rest)?.[0].trim().split(' ');
  if (phrase) return phrase.some((w) => followers.test(w)) ? PASS : ask(value);
  if (inflected.test(value)) return PASS;
  // 値の直後で文が終わる、または引用符や日本語で区切られる場合だけを対象にする。
  return /^\s*(?:$|[,;"'`]|\P{ASCII})/u.test(rest) ? ask(value) : PASS;
}

// 説明や記号をまたいだ同じ行の値。呼び出し、参照、宣言、属性、色は除く。
const run = /[A-Za-z0-9!@#$%^&*+/_-]{6,}/g;
const codeLine =
  /[;{}]|=>|[\w$]\(|^\s*(?:import|export|const|let|var|def|func|fn|function|return|if|for|while|class|type)\b|<\/?[a-z][^<>]*>/i;
// 表や一覧の HTML は、タグを除いた文字だけの行として扱う。
const plain = (line) =>
  line.replace(/<\/?(?:t[dhr]|d[dt]|li|p|span|strong|b|code|pre|div|br)\b[^<>]*>/gi, ' ');
function nearby(line, start = 0) {
  const code = codeLine.test(line);
  let found = PASS;
  for (const { 0: value, index } of line.matchAll(run)) {
    if (index < start) continue;
    const before = line.slice(Math.max(0, index - 24), index);
    const after = line.slice(index + value.length, index + value.length + 24);
    if (/^\??(?:\(|\.[A-Za-z_$])/.test(after) || /[\w)\]]\??\.$/.test(before)) continue;
    if (/^#(?:[\da-f]{6}|[\da-f]{8})$/i.test(value)) continue;
    if (/\b(?:id|name|for|class\w*|href|src|key|htmlFor|data-[\w-]+)=["'{]?$/i.test(before))
      continue;
    if (code && !/["'`][^"'`]*$/.test(before) && /^\s*(?:[,)}\]]|[:=](?!=))/.test(after)) continue;
    if (nameOnly.test(value) && strength(value.replace(nameOnly, '')) < 2) continue;
    const level = Math.max(...value.split('/').map(strength));
    if (level === 2) return STOP;
    // Chrome120 などの製品名と、src/auth2/token.ts のような場所。
    if (product.test(value)) continue;
    if (
      level < 2 &&
      /^(?:(?:[\w-]+\/)+[\w-]*\.[a-z]{2,4}\b|(?:[\w-]+\/){2,}$)/.test(line.slice(index))
    )
      continue;
    if (level === 1 && !code) {
      if (/(?:[:=]|は|が|\bis)\s*["'`「『]?$/u.test(before)) return STOP;
      found = ask(value);
    }
  }
  return found;
}

// 語の後ろの3行。見出し・YAML・三重引用符・配列のように、値だけが置かれた行を対象にする。
function following(text, state) {
  let found = PASS;
  let count = 0;
  for (const raw of text.split('\n')) {
    const line = plain(raw);
    // 空行とコードの囲みは行数に数えない。
    if (/^\s*(?:(?:`{3}|~{3})\w*\s*)?$/.test(line)) continue;
    if (++count > 3 || found.level === 2) break;
    if (/^\s*VALUES\s*\(/i.test(line)) {
      found = highest(found, nearby(line.replace(/[()]/g, ' ')));
      continue;
    }
    const cell =
      /^\s*(?:[-+*•]\s+){0,2}(?:["']?([\w.-]{1,30})["']?\s*[:=]\s*(?:[|>][+-]?\s*)?)?(["'`「]?)([^\s"'`「」]+)["'`」]?[\s,;})\]]*$/u.exec(
        line,
      );
    if (!cell) {
      if (!codeLine.test(line)) found = highest(found, nearby(line));
      continue;
    }
    const [, label = '', quote, value] = cell;
    if (nameOnly.test(label)) continue;
    if (/^(?:value|default|data|content|raw|plain\w*)$/i.test(label))
      found = highest(found, assigned(quote + value + quote, state.key, state.tail, ':'));
    else if (strength(value) === 2 || (!label && mixed(value)))
      found = nearby(quote + value + quote);
    else if (count === 1 && !label && state.separated && (quote || !/[,;)}\]]\s*$/.test(line)))
      found = highest(found, assigned(quote + value + quote, state.key, '', '='));
    else if (count === 1 && !label && state.open && !/[^\w"'`「」\s]/.test(line))
      found = highest(found, literalLevel(value));
    if (!label && mixed(value) && strength(value) < 2) found = STOP;
  }
  return found;
}

// 見出し行に認証の語がある CSV・TSV・Markdown の表。同じ列の値を調べる。
function column(header, offset, body) {
  if (header.length > 500 || /[{}()=<>]|["']\s*:|[,;]\s*$/.test(header)) return PASS;
  const mark = ['|', '\t', ';', ','].find((c) => header.includes(c));
  if (!mark) return PASS;
  const index = header.slice(0, offset).split(mark).length - 1;
  const size = header.split(mark).length;
  let found = PASS;
  for (const line of body.split('\n').slice(0, 50)) {
    const cells = line.split(mark);
    if (cells.length !== size || /[{}()=<>]/.test(line) || found.level === 2) break;
    found = highest(found, literalLevel(cells[index].trim().replace(/^["'`]|["'`]$/g, '')));
  }
  return found;
}

// 環境変数の一覧の value 欄、XML の要素。
function paired(text, before, key, tail) {
  const value = /^["']?\s*,?\s*["']?(?:\w*value|data|default|content)["']?\s*[:=]\s*([^\n]+)/i.exec(
    text,
  )?.[1];
  if (value) return assigned(value, key, tail, '=');
  const element = before === '<' ? /^(?:\s[^<>\n]*)?>\s*([^<]+)<\//.exec(text)?.[1] : undefined;
  return element !== undefined && !placeholder(element) ? STOP : PASS;
}
// 語より前にある値。比較の左辺と、同じ行の混在する値。
function preceding(text) {
  const compared = /(["'`])([^"'`\n]+)\1\s*[!=]==?\s*(?:[\w$]+\.)*$/.exec(text)?.[2];
  if (compared && !placeholder(compared) && !words.test(compared)) return STOP;
  return nearby(text.slice(text.lastIndexOf('\n') + 1)).level === 2 ? STOP : PASS;
}

function around(text, { 0: name, index }) {
  const end = index + name.length;
  const window = text.slice(end, end + 600).replace(/[ \t\u00a0\u3000]{3,}/g, '  ');
  const [tail] = /^[\w$-]*/.exec(window);
  const previous = text.slice(Math.max(0, index - 80), index);
  const [before] = /[\w$-]*$/.exec(previous);
  const after = window.slice(tail.length);
  const key = (before + name + tail).replace(/^-+/, '');
  const size = after.indexOf('\n');
  const line = size < 0 ? after : after.slice(0, size);
  const next = size < 0 ? '' : after.slice(size + 1);
  if (strength(tail) === 2) return STOP;

  const separator =
    /^(?:\.(?:value|text|data|raw))?(?:\[\d*\])?["'`\])}」』>*?!]*([ \t\u3000]*)(===?|!==?|:=|\+=|=>|->|\?\?=|\|\|=|[:=→]|%3D)([ \t\u3000]*)/iu.exec(
      after,
    );
  // ${NAME:既定値} の既定値。${NAME:?説明} は値ではない。
  const fallback = /\$\{[\w.-]*$/.test(previous) && /^:(\?|[^\s}$]{3,})/.exec(after)?.[1];
  if (fallback) return fallback === '?' || placeholder(fallback) ? PASS : STOP;
  const state = { key, tail, separated: false, open: false };
  let result = PASS;
  if (separator) {
    const value = after.slice(separator[0].length).split('\n')[0].trimEnd();
    // 値が次の行から始まる代入、YAML の複数行、配列、三重引用符。
    state.open = /^(?:[|>][+-]?\d?|"{3}|'{3}|`|\\|[[({]+)?$/.test(value);
    state.separated = state.open && !/^[[({]+$/.test(value);
    const context = {
      spaced: !!separator[1] && !!separator[3],
      member: /[\w$)\]]\??\.$/.test(previous.slice(0, previous.length - before.length)),
      declared: /(?:^|\s)(?:const|let|var)\s+$/.test(
        previous.slice(0, previous.length - before.length),
      ),
    };
    if (!state.open) result = assigned(value, key, tail, separator[2], context);
  } else {
    state.open = /^[\s"'`*#|)\]）」-]*$/u.test(line);
    const flag = before.startsWith('-') && /^[ \t]+["']?([A-Za-z0-9][^\s"']*)/.exec(line)?.[1];
    const setter =
      (/^set/i.test(before) || /^\.(?:set|equals\w*|setValue)\(/.test(line)) &&
      /\(\s*(?:["'`][^"'`]*["'`]\s*,\s*)*["'`]([^"'`]+)["'`]/.exec(line)?.[1];
    // Authorization Basic … の符号化された値には数字がないことがある。
    const encoded =
      /^authorization$/i.test(name) && /^\W{0,4}(?:basic|token)\s+([\w+/=]{8,})/i.exec(line)?.[1];
    if (flag && !words.test(flag) && (before.startsWith('--') || !followers.test(flag)))
      return STOP;
    if (encoded && /[a-z][A-Z]/.test(encoded)) return STOP;
    result = highest(
      first(line),
      paired(after, text[index - before.length - 1], key, tail),
      setter ? literalLevel(setter) : PASS,
    );
  }
  // Kubernetes の Secret は、欄の名前に関係なく data の値がすべて認証値。
  if (/^secret$/i.test(name) && /kind:\s*$/.test(previous))
    for (const [, value] of next.matchAll(/^\s+[\w.-]+:\s*["']?([^\s"']{6,})/gm))
      if (!placeholder(value)) return STOP;
  const own = before + name + tail;
  const near = highest(result, nearby(own + line.slice(0, 120), own.length), preceding(previous));
  if (!next || near.level === 2) return near;
  const head = previous.slice(previous.lastIndexOf('\n') + 1);
  const eol = text.indexOf('\n', end);
  return highest(
    near,
    state.open || !codeLine.test(plain(head + own.slice(before.length) + line))
      ? following(next, state)
      : PASS,
    column(text.slice(index - head.length, eol), head.length, text.slice(eol + 1, eol + 4000)),
  );
}

// ログイン処理の引数。認証の語がなくても、直接書かれた2つ目以降の値を調べる。
const login = /\b(?:log_?in|sign_?in|log_?on|authenticate)\s*\(([^()\n]{1,200})\)/gi;

const spelled =
  /^(?:[a-z]*task|risk|disk|desk|helpdesk|mask|ask|flask|kiosk|dusk|brisk|whisk|asterisk)(?:-[a-z]{1,16})+$/i;
// 全角の英数字と記号、JSON の中に入った引用符・改行も、元の文字として調べる。かっこは日本語の説明に使うため残す。
// 調べた位置を原文の位置に戻せるよう、長さが変わった所を記録する。
function normalize(input) {
  const wide = input.replace(/[！-＇＊-：＝-Ｚ＿-ｚ]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 0xfee0),
  );
  const marks = [[0, 0]];
  let text = '';
  let last = 0;
  // 連続する逆斜線は先頭からだけ照合する。途中から照合し直すと長さの2乗の時間がかかる。
  for (const { 0: found, 1: mark, index } of wide.matchAll(
    /(?<!\\)\\+(["'`nr])|\r\n?|\u2028|\u2029/g,
  )) {
    text += wide.slice(last, index) + (!mark || /[nr]/.test(mark) ? '\n' : mark);
    last = index + found.length;
    marks.push([text.length, last]);
  }
  text += wide.slice(last);
  function origin(position) {
    let low = 0;
    let high = marks.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (marks[middle][0] <= position) low = middle;
      else high = middle - 1;
    }
    return marks[low][1] + position - marks[low][0];
  }
  return { text, slice: (start, end) => input.slice(origin(start), origin(end - 1) + 1) };
}
// 記号の途中で切れた候補を、空白・引用符・区切りまで広げる。日本語の前後は含めない。
function widen(text, [start, end], from) {
  if (/^[\x21-\x7e]/.test(text.slice(start, start + 1)))
    while (start > from && /[^\s"'`=:;,<>|(){}\P{ASCII}]/u.test(text[start - 1])) start--;
  if (/[\x21-\x7e]/.test(text[end - 1]))
    while (end < text.length && /[^\s"'`;,<>|\P{ASCII}]/u.test(text[end])) end++;
  const tail = /[)\]}.]+$/.exec(text.slice(start, end))?.[0].length ?? 0;
  return [start, Math.max(start + 1, end - tail)];
}

// 停止すべき値があれば、その場で終える。値の候補が残る語は確認に回し、通した語には理由を付ける。
export function inspectSecrets(input) {
  const { text, slice } = normalize(input);
  const stopped = { stop: true, cautions: [], passed: [] };
  const passed = [];
  const spans = new Map();
  // 同じ前後関係の繰り返しは、最初の判定を使う。
  const memo = new Map();
  function examine(match) {
    const { 0: name, index } = match;
    const end = index + name.length;
    const from = Math.max(0, index - 700);
    const id = index - from + '/' + text.slice(from, end + 4700);
    if (!memo.has(id)) {
      const { spans: found = [], ...rest } = judge(match);
      memo.set(id, { ...rest, spans: found.map(([a, b]) => [a - index, b - index]) });
    }
    return memo.get(id);
  }
  function judge(match) {
    const result = around(text, match);
    if (result.level > 1) return result;
    const found = linked({
      text,
      index: match.index,
      name: match[0],
      strong: (item) => strength(item) === 2,
      known: result.level && !explain(result.value) ? [result.value] : [],
    });
    return found.spans.length
      ? { level: 1, spans: found.spans }
      : { ...PASS, reason: found.reason };
  }
  // 1つの値に複数の語が結び付くときは、直前の語を示す。
  function add([start, end], name, index) {
    const old = spans.get(start);
    if (!old || (index <= start && index > old.index) || end > old.end)
      spans.set(start, { start, end: Math.max(end, old?.end ?? 0), name, index });
  }
  let wide = [0, 0];
  for (const match of text.matchAll(new RegExp(names, 'giu'))) {
    const { 0: name, index } = match;
    const result = examine(match);
    if (result.level > 1) return stopped;
    if (!result.level) passed.push({ name, reason: result.reason });
    const end = index + name.length;
    for (const [a, b] of result.spans) {
      const span = [a + index, b + index];
      // 広げた範囲に収まる候補は、長い行で同じ所を何度も調べないよう、そのまま使う。
      if (span[0] < wide[0] || span[1] > wide[1])
        wide = widen(text, span, span[0] >= end ? end : 0);
      add(wide, name, index);
    }
  }
  for (const match of text.matchAll(login))
    for (const { 1: value, index } of [...match[1].matchAll(/["'`]([^"'`]*)["'`]/g)].slice(1)) {
      const { level } = literalLevel(value);
      if (level > 1) return stopped;
      const start = match.index + match[0].indexOf(match[1]) + index + 1;
      if (level) add([start, start + value.length], 'ログイン処理の引数', match.index);
    }
  // 英単語の一部（task-management など）と区別できない、英字に続く鍵の接頭辞。
  for (const { 0: value, index } of text.matchAll(/[a-z]{1,40}(?<=sk)-[\w-]{8,}/gi))
    if (spelled.test(value)) passed.push({ name: 'sk-', reason: 'prose' });
    else add([index, index + value.length], '鍵の形', index);

  const cautions = [];
  let line = 1;
  let position = 0;
  let covered = 0;
  for (const { start, end, name } of [...spans.values()].sort((a, b) => a.start - b.start)) {
    if (end <= covered) continue;
    covered = end;
    for (; position < start; position++) if (text[position] === '\n') line++;
    cautions.push({ line, name, value: slice(start, end) });
  }
  return { stop: false, cautions, passed };
}
export const hasCredentialValue = (text) => inspectSecrets(text).stop;

const cover = '●●●●';
const shown = 20;
// parts は [場所, 本文, 見出しの行数] の一覧。場所・行・語だけを rows で返し、値は画面やログに渡さない。
export function reviewCautions(parts) {
  const found = parts.flatMap(([place, text, heading = 0]) =>
    inspectSecrets(text).cautions.map((c) => ({
      ...c,
      place,
      line: Math.max(1, c.line - heading),
    })),
  );
  // 長い値から順に伏せる。短い値は、ほかの語や番号の一部まで伏せない。
  // ファイルの本文は JSON の文字列として送るため、引用符などを変換した形も伏せる。
  const values = [
    ...new Set(found.flatMap(({ value }) => [value, JSON.stringify(value).slice(1, -1)])),
  ]
    .sort((a, b) => b.length - a.length)
    .map((value) => {
      const literal = value.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
      if (value.length >= 4) return literal;
      // 「ab1です」のように、日本語が直接続く場合も伏せる。
      const letter = /^[\x21-\x7e]+$/.test(value) ? '[A-Za-z0-9]' : '[\\p{L}\\p{N}]';
      return '(?<!' + letter + ')' + literal + '(?!' + letter + ')';
    });
  const pattern = values.length ? new RegExp(values.join('|'), 'gu') : undefined;
  const hide = (text) => (pattern ? text.replace(pattern, cover) : text);
  // 同じ行の同じ語に値が並ぶときは、1件にまとめる。
  const places = [
    ...new Map(
      found.map(({ place, line, name }) => [
        JSON.stringify([place, line, name]),
        { place: hide(place), line, name },
      ]),
    ).values(),
  ];
  const rows = places.slice(0, shown);
  const more = places.length - rows.length;
  return {
    rows,
    // API の応答に加える欄。一覧に載せきれない件数も示し、値は件数に関係なくすべて伏せる。
    notice: rows.length ? { cautions: rows, ...(more ? { moreCautions: more } : {}) } : {},
    // 送信する JSON を画面に出すときの写し。送信内容そのものは変えない。
    hidden: (payload) =>
      pattern
        ? JSON.parse(JSON.stringify(payload), (key, item) =>
            typeof item === 'string' && key !== 'model' ? hide(item) : item,
          )
        : payload,
  };
}
