// 通過の理由がどれであっても守る下限。数字、語中の大小の混在、記号のどれかを含む文字列は、
// 参照だと形から分かるものだけを除き、値かもしれないものとして扱う。

// 数字や記号を含む、方式名・規格・製品の版。
const standard =
  /^(?:argon2(?:id?|d)?|pbkdf2|md5|sha-?\d{1,3}(?:[-/]\d{3})?|hmac-?sha-?\d{1,3}|[hrep]s\d{3}|aes-?\d{3}(?:-?(?:gcm|cbc|ctr))?|rsa-?\d{4}|ed25519|x25519|p-?256|secp\d+[kr]1|x\.?509|oauth-?2?(?:\.\d)?|base-?(?:32|58|64)(?:url)?|utf-?(?:8|16)|http\/?[123](?:\.\d)?|tls-?v?1(?:\.\d)?|e2e|i18n|l10n|a11y|k8s|es20\d\d|ipv[46]|h264|[12]fa|auth0|web3|c\+\+|[cf]#|800-(?:38|53|57|63|88|90|131|171|207|218)[a-z]?|(?:cve|cwe|rfc|iso|asvs|sp|owasp|nist|jis|pci)[-_]?[\d.:-]+)$/i;
// 名前に短い版の番号が付いた製品。
const release = /^(?:claude(?:-[a-z]+)?|gpt|gemini|llama)[-_ ]?\d{1,2}(?:[.-]\d{1,2})*$/i;
const extension =
  '(?:[cm]?[jt]sx?|json|ya?ml|md|txt|py|rb|go|rs|java|kt|php|html?|css|scss|toml|ini|lock|svg|png|jpe?g|pdf|csv|xml|sql|sh|ps1|pem|key|crt|log|conf|cfg)';
const file = new RegExp(
  '^(?:[\\w.@~-]+[/\\\\])*[\\w.@-]*[A-Za-z][\\w@-]*\\.' + extension + '$',
  'i',
);
const quantity =
  /^[~<>=^]*\d+(?:\.\d+)?(?:ms|[smhdw]|px|r?em|vh|vw|%|[kmg]i?b|bits?|bytes?|st|nd|rd|th|xx?|k|days?|min|sec|hours?)$/i;
// 数字の並びのうち、形だけで別物と分かるもの。ほかの並びは暗証番号や確認コードかもしれない。
const clock = '(?:[01]?\\d|2[0-4]):[0-5]\\d(?::[0-5]\\d)?';
const code = '(?:20[0-6]|30[0-478]|4(?:0\\d|1[0-8]|2[2-9]|31|51|99)|50[0-5]|[1-5]00)';
const octet = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)';
const figures = new RegExp(
  '^(?:' +
    [
      '\\d{1,3}',
      '\\d{1,3}(?:,\\d{3})+',
      // 日付、月日、時刻とその範囲。
      '(?:19|20)\\d\\d[-/.](?:0?[1-9]|1[0-2])(?:[-/.](?:0?[1-9]|[12]\\d|3[01]))?(?:T[\\d:.+-]*Z?)?',
      '(?:0?[1-9]|1[0-2])/(?:0?[1-9]|[12]\\d|3[01])',
      clock + '(?:[-~]' + clock + ')?',
      // 小数、版、IP アドレス。
      '[~^]?v?\\d{1,3}\\.\\d{1,3}(?:-(?:alpha|beta|rc)[.\\d]*)?',
      '[~^]?v?\\d{1,3}\\.\\d{1,2}\\.\\d{1,3}(?:-(?:alpha|beta|rc)[.\\d]*)?',
      octet + '(?:\\.' + octet + '){3}(?:[:/]\\d{1,5})?',
      // HTTP の応答番号、縦横の大きさ、掛け算、比率。
      code + '(?:[~/]' + code + ')+',
      '\\d{1,3}x\\d{1,3}',
      '\\d{1,2}(?:\\*\\d{1,2})+',
      '24/7|16[:/]9',
    ].join('|') +
    ')$',
);
// 8-12 や 100~200 のような、小さい数から大きい数への範囲。
function ranged(run) {
  const [, from, mark, to] = /^(\d{1,3})([-~])(\d{1,3})$/.exec(run) ?? [];
  return Number(from) < Number(to) && (mark === '~' || to.length < 3);
}
const mark = /[!@#$%^&*+=?~|\\/]/;

// familiar は、認証の説明に使う語かどうかを返す。
export function referring(run, familiar) {
  if (
    standard.test(run) ||
    release.test(run) ||
    quantity.test(run) ||
    figures.test(run) ||
    ranged(run)
  )
    return true;
  // 場所。拡張子、相対の記号、ドライブ名、または説明の語だけの区切りで示されたもの。
  if (/^\.env(?:\.[a-z]+)?$/.test(run)) return true;
  if ((run.length < 300 && file.test(run)) || /^\.{1,2}[/\\][\w./\\@-]*$/.test(run)) return true;
  if (/^[A-Z]:[\\/][\w .\\/-]*$/i.test(run) || /^[a-z][\w+.-]{1,12}:\/\/[^\s@]*$/i.test(run))
    return true;
  if (/^[\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}$/i.test(run)) return true;
  if (/^(?:[a-z][a-z\d-]*\.)+(?:io|com|org|net|dev|test|jp|ai|app)(?::\d{2,5})?$/.test(run))
    return true;
  // 依存や Actions の名前と版。
  if (/^@?[a-z][a-z.-]*\/[a-z][a-z.-]*(?:\/[a-z-]+)*@(?:v?\d{1,3}(?:\.\d{1,3})*|latest)$/.test(run))
    return true;
  if (
    /^@[a-z][a-z-]*\/[a-z][a-z.-]*$/.test(run) ||
    /^#(?:\d{1,5}|[\da-f]{3}|[\da-f]{6})$/i.test(run)
  )
    return true;
  // 100 req/min のような割合。
  if (/^[a-z]+\/(?:s|sec|min|h|hour|day)$/.test(run)) return true;
  // 説明の語を1つの記号でつないだもの（read/write）。記号が続くものは含めない。
  if (/[!@#$%^&*+=?~|\\/]{2}/.test(run.replace(/::|\/\/|&&|\|\||\+\+/g, ' '))) return false;
  // API の場所 /api/v1/sessions。版の番号のほかに数字を含まない。
  const words = run.replace(/^[@~]?\//, '').split(/[!#$%^&*+=?~|\\/@:{}]+|(?<=\/)v\d{1,2}(?=\/|$)/);
  return (
    words.every((word) => !word || (!/\d/.test(word) && familiar(word))) ||
    (/^\/?(?:[a-z_{}:*.-]+\/|v\d{1,2}\/)+(?:[a-z_{}:*.-]+|v\d{1,2})?$/.test(run) &&
      run.split(/[/{}:*]+|v\d{1,2}/).every((word) => !word || familiar(word)))
  );
}

// 文字列の両端の記号を外し、値かもしれない文字種なら true を返す。
export function suspicious(raw, familiar) {
  const run = raw.replace(/^[-*>.:~]+(?=\w)|[.,:!?]+$/g, '').replace(/^([A-Za-z][a-z-]*)=$/, '$1');
  if (run.length < 4) return false;
  // 色や番号の # は、後ろに記号が続かないときだけ。
  if (/^#.*[!?]$/.test(raw)) return true;
  // 桁数だけで決まる数字は、欄の名前や単位を見る側で調べる。
  if (/^\d+$/.test(run)) return false;
  const inner = /[A-Za-z\d]/.test(run) && mark.test(run.replace(/^[#@!$]|\/$/g, ''));
  const cased = /[a-z][-_.]*[A-Z]|[A-Z]{2,}[-_.]*[A-Z]?[a-z]|[A-Z][-_.]+[a-z]/.test(run);
  if (!/\d/.test(run) && !inner && !(cased && !familiar(run.replace(/^X-/, '')))) return false;
  return !referring(run, familiar);
}
