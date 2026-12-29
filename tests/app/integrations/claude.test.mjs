import test from 'node:test';
import assert from 'node:assert/strict';
import { callClaude, checkPublic, message } from '../../../app/integrations/claude.mjs';
import { reply, answer } from '../../helpers/ai-provider.mjs';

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
  for (const [status, make] of [
    [
      'unknown',
      () => {
        throw new DOMException(key, 'TimeoutError');
      },
    ],
    ['failed', () => new Response(key, { status: 401 })],
    ['unknown', () => new Response(key, { status: 503 })],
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
    ],
  ]) {
    let calls = 0;
    assert.deepEqual(
      await callClaude(payload, key, async () => {
        calls++;
        return make();
      }),
      { status },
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
