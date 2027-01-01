// Git に未登録のファイルや未ステージの編集で止まるときの案内。名前だけを扱い、中身は読まない。
// 文面は利用者への応答だけに使う。登録簿、ログ、AI への送信には含めない。
export class UnsettledError extends Error {
  unsettled = true;
  constructor(lead, files, next = '') {
    super([lead, files, next].filter(Boolean).join('\n\n'));
    this.files = files;
  }
}

const shown = 5;
const longest = 300;

// 改行や向きを変える文字で、案内の行や拡張子を偽れないようにする。
function visible(path) {
  const chars = [...path];
  const text = chars.length > longest ? chars.slice(0, longest).join('') + '…' : path;
  return text
    .replaceAll('\\', '\\\\')
    .replace(
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\ufffd]/gu,
      (char) => '\\u{' + char.codePointAt(0).toString(16) + '}',
    );
}

// git status --porcelain=v1 -z の出力。改名とコピーは、次の項目に元の名前が続く。
export function parseStatus(text) {
  const entries = [];
  const fields = text.split('\0');
  for (let i = 0; i < fields.length; i++) {
    if (!fields[i]) continue;
    const state = fields[i].slice(0, 2);
    const path = fields[i].slice(3);
    // 競合の解決は別の操作になるため、ほかのファイルを原因として示さない。
    if (/U|AA|DD/.test(state)) return [];
    if (/[RC]/.test(state)) i++;
    const kind = state === '??' ? 'untracked' : state[1] === ' ' ? 'staged' : 'edited';
    entries.push({ kind, path });
  }
  return entries;
}

const nested = (path) => path.endsWith('/');

export function unsettledText(entries, { staged = false, truncated = false, exclude } = {}) {
  const more = truncated ? ' 件以上' : ' 件';
  const groups = [
    [
      'untracked',
      'Git に未登録',
      (rows) =>
        'コミットするか、除外に加えてください。除外は .gitignore に書き、.gitignore もコミットします。自分の PC だけなら .git/info/exclude に書きます' +
        (exclude ? '（この案件では「' + visible(exclude) + '」）' : '') +
        '。' +
        (rows.some(({ path }) => nested(path))
          ? '別の Git リポジトリはコミットせず、除外に加えてください。'
          : ''),
    ],
    [
      'edited',
      '編集後に未ステージ',
      () => 'コミットするか、元に戻してください。元に戻すと、編集した内容は消えます。',
    ],
    ...(staged ? [['staged', 'ステージ済みで未コミット', () => 'コミットしてください。']] : []),
  ];
  return groups
    .flatMap(([kind, title, fix]) => {
      const rows = entries.filter((entry) => entry.kind === kind);
      if (!rows.length) return [];
      const rest = rows.length - shown;
      return [
        [
          title + '（' + rows.length + more + '）',
          ...rows
            .slice(0, shown)
            .map(
              ({ path }) => '・「' + visible(path) + '」' + (nested(path) ? '（別の Git リポジトリ）' : ''),
            ),
          ...(rest > 0 ? ['・ほか ' + rest + more] : []),
          '直し方　' + fix(rows),
        ].join('\n'),
      ];
    })
    .join('\n\n');
}
