import { test } from 'node:test';

const names = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'AssertionError',
  'TimeoutError',
  'AbortError',
  'AggregateError',
  'SocketError',
]);
// 本文から取り出すのは、値を含まない固定の語句・時間・Chrome のエラー名だけ。
const phrases = [
  /Timeout \d+ms exceeded/,
  /Target page, context or browser has been closed/,
  /Target crashed/,
  /Execution context was destroyed/,
  /strict mode violation/,
  /net::ERR_[A-Z_]+/,
  /fetch failed/,
  /socket hang up/,
  /Server could not start/,
  /隔離サーバーの起動に失敗しました/,
];
const api =
  /^(?:locator|page|frame|browser|browserContext|browserType|elementHandle|jsHandle|route|request|response|mouse|keyboard)\.[a-zA-Z]+(?=:)/;
const code = /^(?:E[A-Z]{2,20}|(?:ERR|UND_ERR)_[A-Z_]{1,40})$/;
const plain = (value) =>
  value == null ||
  typeof value === 'boolean' ||
  (Number.isInteger(value) && value >= 0 && value < 1000);

function describe(error) {
  const message = String(error?.message ?? '');
  const first = message.split('\n', 1)[0];
  const parts = [
    names.has(error?.name) ? error.name : '不明な例外',
    api.exec(first)?.[0],
    phrases.map((phrase) => phrase.exec(first)?.[0]).find(Boolean),
    code.test(error?.code) && error.code,
  ];
  // 比較値は状態コードや件数などの小さな整数と真偽値だけを示す。
  if (error?.code === 'ERR_ASSERTION' && plain(error.actual) && plain(error.expected))
    parts.push('実際 ' + error.actual + ' 期待 ' + error.expected);
  return parts.filter(Boolean).join(' ');
}

// Playwright の失敗には遷移先 URL、DOM、入力、通信ログが含まれる。
// 元例外や cause をテストランナーへ渡さず、値を含まない分類とテスト内の行番号だけを返す。
export async function withoutBrowserDetails(run) {
  try {
    await run();
  } catch (error) {
    // 補助関数の行だけでは呼び出しを特定できないため、呼び出し元の行も内側から順に並べる。
    const lines = String(error?.stack)
      .split('\n')
      .map((frame) => /^\s+at .*\.e2e\.mjs:(\d+):\d+\)?$/.exec(frame)?.[1])
      .filter(Boolean);
    const reasons = [];
    for (let e = error; e && reasons.length < 4; e = e.cause) reasons.push(describe(e));
    // eslint-disable-next-line preserve-caught-error -- 元例外の URL やログを公開しない
    throw new Error(
      'ブラウザ操作の検証に失敗しました。' +
        'テスト行 ' +
        (lines.join(' ← ') || '不明') +
        '（' +
        (reasons.join(' ← ') || '不明な例外') +
        '）',
    );
  }
}

export function browserTest(name, run) {
  return test(name, (t) => withoutBrowserDetails(() => run(t)));
}
