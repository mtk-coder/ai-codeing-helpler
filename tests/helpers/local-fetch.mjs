import http from 'node:http';
import { Readable } from 'node:stream';

// サーバーは無通信の接続を約6秒で閉じる。試験側の同期処理(Git・SQLite)が続くと、
// 閉じる直前の接続を再利用した POST が ECONNRESET になるため、要求ごとに専用の接続を使う。
// ブラウザは切れた再利用接続への要求を自動で送り直すので、画面の利用では起きない。
// Connection: close は送らない。上限超過の本文を読み切る前に閉じられ、413 を受け取れなくなる。
async function exchange(url, { method = 'GET', headers, body }) {
  const agent = new http.Agent({ keepAlive: true });
  try {
    return await new Promise((resolve, reject) => {
      const req = http.request(url, { method, headers, agent }, async (res) => {
        try {
          const chunks = await res.toArray();
          const { statusCode: status, headers } = res;
          resolve(new Response(Buffer.concat(chunks), { status, headers }));
        } catch (error) {
          reject(error);
        }
      });
      req.on('error', reject);
      if (body?.[Symbol.asyncIterator]) Readable.from(body).on('error', reject).pipe(req);
      else req.end(body);
    });
  } finally {
    agent.destroy();
  }
}

export async function localFetch(url, options = {}) {
  try {
    return await exchange(url, options);
  } catch (cause) {
    // 通信の例外には呼び出し元の行が残らない。ここで包み、試験内の行を追えるようにする。
    throw new Error('request failed', { cause });
  }
}
