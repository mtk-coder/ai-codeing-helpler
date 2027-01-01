import { once } from 'node:events';

// Chrome は要求を送らない予備の接続を残すことがある。Node の close はこの接続を待機中とみなさず、
// 切れるまで完了しない。サーバーの終了と同じく、残った接続も切ってから完了を待つ。
export async function stopServer(server) {
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}
