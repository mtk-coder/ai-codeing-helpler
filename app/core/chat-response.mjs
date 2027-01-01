import { checkText } from '../integrations/claude.mjs';

// 単語ではなく、ログ行・スタックトレース・認証用 URL・利用者のパスの形で判定する。
const internal =
  /^\s*(?:\[(?:debug|trace|error|warn(?:ing)?|info|log|fatal|std(?:err|out))\]|(?:debug|trace|warn(?:ing)?|info|fatal|std(?:err|out))\s*[:=]\s*\S|traceback\b|\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d\S*\s+\[?(?:debug|trace|error|warn|info|fatal)\b)|^\s*at\s+\S+.*:\d+|\b(?:session|client)[_-]?id["']?\s*[:=]\s*["']?[a-z0-9-]{6,}|https?:\/\/\S*[?&#](?:code|state|session|sig|signature|key)=[^\s<{$]|\b[a-z]:[\\/](?!\/)|\/(?:home|Users|tmp)\/|(?=[a-z0-9+_=-]*\d)(?=[\d+_=-]*[a-z])[a-z0-9+_=-]{32,}|\\(?:u[0-9a-f]{4}|x[0-9a-f]{2})/imu;
// 説明文の「error: …」と区別するため、行頭の大文字の水準名だけをログとみなす。
const logged =
  /^\s*(?:ERROR|CRITICAL|SEVERE)\s*[:\]|-]|^\s*\[?\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d\S*\s[^\n]{0,80}\b(?:DEBUG|TRACE|INFO|WARN(?:ING)?|ERROR|FATAL|CRITICAL|SEVERE)\b|^\s*(?:Exception in thread "|Caused by: |File "[^"\n]+", line \d)|["']level["']\s*:\s*["'](?:debug|trace|info|warn(?:ing)?|error|fatal|critical)["']|(?:^|[\s"'`(=:])\/root\//m;

// 画面への一時表示専用。例外、プロバイダーのエラー、内部イベントは受け取らない。
function safe(text) {
  if (typeof text !== 'string' || !text.isWellFormed() || Buffer.byteLength(text) > 128 * 1024)
    return false;
  try {
    checkText(text);
    return !internal.test(text) && !logged.test(text);
  } catch {
    return false;
  }
}

export function inspectReply(raw, stage) {
  if (raw == null || (typeof raw === 'string' && !raw.trim())) return { failure: 'empty' };
  if (!safe(raw)) return { failure: 'hidden' };
  const unverified = raw;
  if (stage === 'consult' && !/^\s*[{[]/.test(raw)) return { answer: raw };
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return { failure: 'format', unverified };
  }
  if (stage === 'consult') {
    const answer = value?.answer;
    if (
      typeof answer === 'string' &&
      Object.keys(value).length === 1 &&
      safe(answer) &&
      answer.trim()
    )
      return { answer };
    return { failure: 'fields', unverified };
  }
  const keys =
    stage === 'compare' ? ['status', 'findings', 'candidates'] : ['candidateId', 'patch', 'blocks'];
  const complete = keys.every((k) => value?.[k] != null);
  return {
    failure: complete ? (stage === 'compare' ? 'evidence' : 'patch') : 'fields',
    unverified,
  };
}
