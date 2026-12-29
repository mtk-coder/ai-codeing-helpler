import { test } from 'node:test';

// Playwright の失敗には遷移先 URL、DOM、入力、通信ログが含まれる。
// 元例外や cause をテストランナーへ渡さず、固定の診断とテスト内の行番号だけを返す。
export async function withoutBrowserDetails(run) {
  try {
    await run();
  } catch (error) {
    const line = /\.e2e\.mjs:(\d+):\d+/.exec(error?.stack)?.[1];
    // eslint-disable-next-line preserve-caught-error -- 元例外の URL やログを公開しない
    throw new Error('ブラウザ操作の検証に失敗しました。' + (line ? 'テスト行 ' + line : ''));
  }
}

export function browserTest(name, run) {
  return test(name, (t) => withoutBrowserDetails(() => run(t)));
}
