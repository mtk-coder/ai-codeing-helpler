import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { localFetch } from './local-fetch.mjs';

// Windows で一時作業ディレクトリを削除する前に子を終了させる。
const stops = new WeakMap();
export function isolated(t, setup) {
  const list = [];
  stops.set(t, list);
  t.after(async () => {
    for (const stop of list) await stop();
  });
  return setup(t);
}
export async function serve(t, home, repo, cwd = undefined) {
  const script = fileURLToPath(new URL('../../app/review.mjs', import.meta.url));
  const child = spawn(process.execPath, [script, 'serve', ...(repo ? [repo] : [])], {
    cwd,
    env: { ...process.env, HOME: home, USERPROFILE: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const done = once(child, 'exit');
    child.kill();
    await done;
  };
  stops.get(t).push(stop);
  const reader = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(reader, 'line', { signal: AbortSignal.timeout(15000) }),
    once(child, 'exit').then(() => {
      throw new Error('隔離サーバーの起動に失敗しました。');
    }),
  ]);
  const url = new URL(line.split('Dashboard: ')[1]);
  const request = (path, body) =>
    localFetch(new URL(path, url), {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + url.hash.slice(1),
        Origin: url.origin,
        'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json',
      },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
  return { url, request, stop };
}
