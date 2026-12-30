import { checkPublic } from '../integrations/claude.mjs';

// 画面への一時表示専用。例外、プロバイダーのエラー、内部イベントは受け取らない。
function safe(text) {
  if (typeof text !== 'string' || !text.isWellFormed() || Buffer.byteLength(text) > 128 * 1024)
    return false;
  try {
    checkPublic(text);
    return !/(?:\b(?:auth|jwt|oauth|debug|trace|stderr|stdout|stack|exception|error|warn|info|log|session|rpc|headers?|traceback|client[_-]?id)\b|認証|秘密|シークレット|アクセスキー|トークン|ログイン|内部ログ|暗証|合言葉|https?:\/\/|[a-z]:[\\/]|\/(?:home|Users|tmp)\/|(?:^|\s)at\s+\S+.*:\d+|[a-zA-Z0-9+_=-]{32,}|\\(?:u[0-9a-f]{4}|x[0-9a-f]{2}))/imu.test(
      text,
    );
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
