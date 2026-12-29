import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { launchOptions } from '../../../app/integrations/codex.mjs';
import { mockCodex } from '../../helpers/codex.mjs';

test('専用環境とブラウザー認証の取消・失効・ログアウト', async () => {
  const options = launchOptions('private');
  assert.deepEqual(Object.keys(options.env), [
    'SystemRoot',
    'HOME',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'TEMP',
    'TMP',
    'CODEX_HOME',
    'RUST_LOG',
  ]);
  assert.equal(options.stdio[2], 'ignore');
  const flags = { wait: true };
  const { client, calls } = mockCodex(flags);
  assert.equal((await client.settings('login')).state, 'waiting');
  assert.equal((await client.settings('cancel')).state, 'signedOut');
  assert.equal(calls.at(-1).method, 'account/login/cancel');
  flags.wait = false;
  for (const action of ['logout', undefined]) {
    await client.settings('login');
    await setImmediate();
    assert.equal((await client.settings()).state, 'ready');
    flags.expired = !action;
    assert.equal((await client.settings(action)).state, action ? 'signedOut' : 'expired');
    assert.throws(client.ticket);
  }
});
test('不正なURL、MCP、隔離失敗では本文を送らない', async () => {
  for (const flags of [
    { url: 'https://example.invalid/' },
    { inherited: true },
    { mcp: true },
    { unsafe: true },
  ]) {
    const { client, calls } = mockCodex(flags);
    const result = await client.settings('login');
    if (flags.unsafe) {
      await setImmediate();
      await client.settings();
      await assert.rejects(client.send(() => assert.fail()));
    } else assert.deepEqual(result, { state: 'failed', authUrl: undefined });
    assert.ok(!calls.some((c) => c.method === 'turn/start'));
  }
});

test('サーバーからツール要求が届いたら応答・再送せず停止', async () => {
  const { client, calls } = mockCodex({ tool: true });
  await client.settings('login');
  await setImmediate();
  await client.settings();
  const result = await client.send(() => ({ row: {}, payload: { text: '合成データ' } }));
  assert.equal(result.result.status, 'unknown');
  assert.equal(calls.at(-1).method, 'turn/start');
  assert.throws(client.ticket);
});
