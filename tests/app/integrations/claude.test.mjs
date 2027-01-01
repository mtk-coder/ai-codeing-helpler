import test from 'node:test';
import assert from 'node:assert/strict';
import { callClaude, checkPublic, checkText, message } from '../../../app/integrations/claude.mjs';
import { envelope, reply, answer, thinking } from '../../helpers/ai-provider.mjs';

test('Claude Messages ヘッダーと生成結果。異常応答・秘密・タイムアウトで再試行しない', async () => {
  const key = 'synthetic-value';
  const payload = message('変更', []);
  const success = await callClaude(payload, key, async (url, init) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer ' + key);
    assert.equal(init.headers['anthropic-version'], '2026-10-21');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(init.body), payload);
    return reply();
  });
  assert.deepEqual(success, { status: 'success', text: JSON.stringify(answer) });
  for (const [status, make, failure] of [
    [
      'unknown',
      () => {
        throw new DOMException(key, 'TimeoutError');
      },
      'network',
    ],
    ['failed', () => new Response(key, { status: 401 }), 'auth'],
    ['unknown', () => new Response(key, { status: 503 }), 'server'],
    ['invalid', () => new Response(key)],
    ['invalid', () => reply({ ...answer, blocks: [] })],
    ['invalid', () => reply({ ...answer, blocks: [{ reason: key }] })],
    ['invalid', () => reply({ ...answer, patch: answer.patch + key })],
    ['invalid', () => reply({ ...answer, patch: answer.patch.repeat(3000) })],
    [
      'invalid',
      () =>
        Response.json({
          type: 'message',
          role: 'assistant',
          stop_reason: 'max_tokens',
          content: [],
        }),
      'truncated',
    ],
  ]) {
    let calls = 0;
    assert.deepEqual(
      await callClaude(payload, key, async () => {
        calls++;
        return make();
      }),
      { status, ...(failure ? { failure } : {}) },
    );
    assert.equal(calls, 1);
  }
  for (const text of [
    'api_key=x',
    'password=x',
    'Bearer foo',
    '-----BEGIN RSA PRIVATE KEY-----',
    'ghp_abc',
    key,
  ])
    assert.throws(() => checkPublic(text, key));
});

test('生の生成JSONの余剰・重複キーと不正型を拒否し、文字列中の記号を許可', async () => {
  const patch = answer.patch + '@@ -4 +4 @@\n-x\n+y\n';
  const blocks = [{ reason: '理由: "a": \\b' }, { reason: '確認' }];
  const raw = JSON.stringify({ patch, blocks });
  const send = (text) =>
    callClaude({}, 'synthetic', async () =>
      Response.json({
        type: 'message',
        role: 'assistant',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text }],
      }),
    );
  assert.deepEqual(await send(raw), { status: 'success', text: raw });
  for (const bad of [
    raw.replace('{', '{"command":"x",'),
    raw.replace('{', '{"patch":null,'),
    raw.replace('{', '{"p\\u0061tch":null,'),
    raw.replace('{', '{"blocks":[],'),
    raw.replace('"確認"', '"確認","command":"x"'),
    raw.replace('"確認"', '"確認","reason":"x"'),
    raw.replace('"確認"', '"確認","re\\u0061son":"x"'),
    raw.replace('"確認"', '"\\ud800"'),
    raw.replace('"確認"', 'false'),
    JSON.stringify({ patch: [], blocks }),
    JSON.stringify({ patch, blocks: [blocks[0], null] }),
    JSON.stringify({ patch, blocks: {} }),
  ])
    assert.deepEqual(await send(bad), { status: 'invalid' });
});

test('思考ブロックが付いた応答と分割された本文を種類で読み取る', async () => {
  const text = JSON.stringify(answer);
  const send = (content) => callClaude({}, 'synthetic-value', async () => envelope(content));
  const success = { status: 'success', text };
  assert.deepEqual(await send([thinking, { type: 'text', text }]), success);
  assert.deepEqual(
    await send([
      { type: 'redacted_thinking', data: 'x' },
      { type: 'text', text: text.slice(0, 20) },
      { type: 'text', text: text.slice(20) },
    ]),
    success,
  );
  // 署名で受信全体が 128 KiB を超えても、本文が上限内なら読み取る。
  const large = { ...thinking, signature: 'x'.repeat(200 * 1024) };
  assert.deepEqual(await send([large, { type: 'text', text }]), success);
  assert.deepEqual(await send([thinking]), { status: 'invalid', failure: 'empty' });
  assert.deepEqual(await send([{ type: 'tool_use', name: 'x' }]), { status: 'invalid' });
});

test('拒否・上限到達・利用制限・接続障害を本文なしで区別し、1回だけ通信する', async () => {
  const partial = [{ type: 'text', text: '途中の本文' }];
  const statuses = {
    400: ['failed', 'request'],
    402: ['failed', 'billing'],
    403: ['failed', 'permission'],
    404: ['failed', 'model'],
    413: ['failed', 'size'],
    429: ['failed', 'rate'],
    529: ['failed', 'overloaded'],
    408: ['unknown', 'timeout'],
    504: ['unknown', 'timeout'],
    500: ['unknown', 'server'],
  };
  for (const [respond, status, failure] of [
    [() => envelope([], 'refusal'), 'invalid', 'refused'],
    [() => envelope(partial, 'refusal'), 'invalid', 'refused'],
    [() => envelope(partial, 'max_tokens'), 'invalid', 'truncated'],
    ...Object.entries(statuses).map(([code, expected]) => [
      () => new Response('内部の本文', { status: Number(code) }),
      ...expected,
    ]),
  ]) {
    let count = 0;
    const result = await callClaude({}, 'synthetic-value', async () => {
      count++;
      return respond();
    });
    assert.deepEqual(result, { status, failure });
    assert.equal(count, 1);
  }
});

test('待ち時間の上限に達したら時間切れと区別する', async (t) => {
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort());
  assert.deepEqual(
    await callClaude({}, 'synthetic-value', async (_, { signal }) => signal.throwIfAborted()),
    { status: 'unknown', failure: 'timeout' },
  );
});

test('依頼と資料の検査は用語を許可し、鍵の形・値・非表示文字を拒否する', () => {
  for (const text of [
    'パスワードと token の検証を直す',
    'Bearer 認証の確認漏れを直す',
    "headers.Authorization = 'Bearer ' + token;",
  ])
    assert.doesNotThrow(() => checkText(text, ''));
  for (const text of [
    'api_key=x',
    'password=x',
    'Bearer foo',
    '-----BEGIN RSA PRIVATE KEY-----',
    'ghp_abc',
    'sk-123456789',
    'eyJhbGciOiJIUzI1.eyJzdWIi.sig',
    'https://user:pass@example.test',
    'a\u200bb',
  ])
    assert.throws(() => checkText(text, ''), /秘密情報/);
});
