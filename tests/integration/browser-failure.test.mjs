import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { withoutBrowserDetails } from '../helpers/browser-test.mjs';
import { localFetch } from '../helpers/local-fetch.mjs';
import { stopServer } from '../helpers/stop-server.mjs';

const secret = 'synthetic-unshared-value';
const failure = async (error) => {
  const result = await withoutBrowserDetails(() => Promise.reject(error)).catch((e) => e);
  assert.equal(result.cause, undefined);
  assert.ok(!result.stack.includes(secret));
  return result.message;
};

test('ブラウザ試験の失敗は値を伏せ、元の種類・原因・行を示す', async () => {
  const click = new Error(
    `locator.click: Timeout 7000ms exceeded.\nCall log: http://127.0.0.1/#${secret}`,
  );
  click.name = 'TimeoutError';
  click.stack = `TimeoutError: ${click.message}\n    at C:\\repo\\tests\\e2e\\sample.e2e.mjs:39:80\n    at async file:///C:/repo/tests/e2e/${secret}/sample.e2e.mjs:46:5`;
  assert.match(
    await failure(click),
    /テスト行 39 ← 46（TimeoutError locator\.click Timeout 7000ms exceeded）$/,
  );
  const reset = Object.assign(new Error(secret), { code: 'ECONNRESET' });
  assert.match(
    await failure(new TypeError('fetch failed', { cause: reset })),
    /テスト行 不明（TypeError fetch failed ← Error ECONNRESET）$/,
  );
  const compared = (actual, expected) => {
    try {
      assert.equal(actual, expected);
    } catch (error) {
      return failure(error);
    }
  };
  assert.match(await compared(409, 200), /（AssertionError ERR_ASSERTION 実際 409 期待 200）$/);
  assert.match(await compared(secret, 'x'), /（AssertionError ERR_ASSERTION）$/);
  const odd = Object.assign(new Error(secret), { name: secret, code: secret });
  assert.match(await failure(odd), /（不明な例外）$/);
  assert.match(await failure(secret), /（不明な例外）$/);
});

test('試験用の要求は接続を再利用せず、通信失敗に呼び出し元の行と原因を残す', async (t) => {
  const ports = [];
  const server = createServer((req, res) => {
    ports.push(req.socket.remotePort);
    if (req.url === '/reset') req.socket.resetAndDestroy();
    else res.end(req.headers.connection + ' ' + req.headers['x-synthetic']);
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  for (let i = 0; i < 2; i++) {
    const response = await localFetch(url, { method: 'POST', headers: { 'X-Synthetic': 'a' } });
    assert.equal(await response.text(), 'keep-alive a');
  }
  assert.equal(new Set(ports).size, 2);
  const error = await localFetch(url + '/reset', { method: 'POST' }).catch((e) => e);
  assert.equal(error.cause.code, 'ECONNRESET');
  assert.match(error.stack, /browser-failure\.test\.mjs:\d+/);
});

test('要求を送らない接続が残っていても、試験用のサーバーを止められる', { timeout: 10000 }, async (t) => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const accepted = once(server, 'connection');
  const unused = connect(server.address().port, '127.0.0.1');
  t.after(() => unused.destroy());
  // 切断の通知は環境により ECONNRESET になる。
  unused.on('error', () => {});
  const disconnected = new Promise((resolve) => unused.once('close', resolve));
  await accepted;
  await stopServer(server);
  assert.equal(server.listening, false);
  await disconnected;
});
