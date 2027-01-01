import { randomUUID } from 'node:crypto';
import { claudeKey, claudeTicket } from '../integrations/ai-session.mjs';
import { callClaude, endpoint as claudeEndpoint } from '../integrations/claude.mjs';
import { codex, codexMessage, endpoint as codexEndpoint } from '../integrations/codex.mjs';
import { digest } from '../core/patch.mjs';
import { locked } from '../storage/state.mjs';

const sessions = new WeakMap();
const limit = 128 * 1024;
export const changed = '資料・設定・接続が変わりました。もう一度送信内容を確認してください。';
// 接続先のエラー本文は受け取らない。分類だけから次の操作を案内する。
const failures = {
  auth: 'API キーが無効です。AI接続設定でキーを設定し直してください。',
  billing: '支払い設定または残高に問題があります。Claude Console を確認してください。',
  permission: 'この API キーには利用権限がありません。',
  model: '指定のモデルを利用できません。',
  rate: '利用量の上限に達しています。時間をおいてやり直してください。',
  overloaded: '接続先が混雑しています。時間をおいてやり直してください。',
  network: '接続先と通信できませんでした。ネットワークを確認してください。',
  server: '接続先で障害が発生しています。時間をおいてください。',
};

export function requireValid(ok, message = changed) {
  if (!ok) throw new Error(message);
}

// 送信前の確認・機密の検査・隔離した接続・直前の再照合を、AI に案を作らせる画面で共通にする。
// prepare は最新の登録簿から送信内容を組み立てる。確認した内容と1文字でも違えば送信しない。
export async function confirmedSend(
  { c, body, session, purpose, prepare, validate, tooLarge, failed, guidance },
  { connection, request } = {},
) {
  const { action, provider, confirmation } = body;
  requireValid(['Claude', 'Codex'].includes(provider) && ['preview', 'send'].includes(action));
  const client = provider === 'Codex' ? (connection ?? codex(c)) : null;
  const key = claudeKey();
  requireValid(client || key?.trim(), 'AI接続設定で Claude のキーを設定してください。');
  requireValid(
    !client || client.ready !== false,
    'AI接続設定で Codex にログインしてください。',
  );
  const endpoint = client ? codexEndpoint : claudeEndpoint;
  function ready() {
    const { message, review } = prepare();
    const payload = client ? codexMessage(message) : message;
    requireValid(Buffer.byteLength(JSON.stringify(payload)) <= limit, tooLarge);
    const ticket = client ? client.ticket() : claudeTicket();
    return {
      payload,
      review,
      validate,
      binding: digest(JSON.stringify([purpose, provider, ticket, endpoint, payload])),
    };
  }

  // 本文を保持せず、サーバーごとに短命で一度だけ使える確認番号を発行する。
  if (!sessions.has(session)) sessions.set(session, new Map());
  const pending = sessions.get(session);
  const now = Date.now();
  for (const [id, entry] of pending) if (entry.expires <= now) pending.delete(id);
  const previous = pending.get(confirmation);
  pending.delete(confirmation);
  const { payload, binding, review } = ready();
  if (action === 'preview') {
    const id = randomUUID();
    if (pending.size >= 256) pending.delete(pending.keys().next().value);
    pending.set(id, { binding, expires: now + 300000 });
    return {
      preview: { confirmation: id, endpoint, payload: review.hidden(payload), ...review.notice },
    };
  }
  requireValid(previous?.binding === binding);
  requireValid(body.approved === true, '明示的な承認が必要です。');
  requireValid(
    !review.notice.cautions || body.acknowledged === true,
    '機密かどうかを判断できない記述があります。確認してから送信してください。',
  );
  const reserve = () =>
    locked(c, () => {
      const latest = ready();
      requireValid(latest.binding === binding && previous.expires > Date.now());
      return latest;
    });
  const result = client
    ? (await client.send(reserve)).result
    : await callClaude(reserve().payload, key, request, validate);
  requireValid(
    result.status === 'success',
    failed +
      ({ ...failures, ...guidance }[result.failure] ??
        '応答の形式または内容を確認できません。自動で再送はしません。'),
  );
  requireValid(ready().binding === binding, '作成中に' + changed);
  return { text: result.text };
}
