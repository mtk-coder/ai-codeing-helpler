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

// git status --porcelain=v2 -z の出力。v1 では、サブモジュールの中の変更を区別できない。
// 改名とコピー（種類 2）は、次の項目に元の名前が続く。
// 種類が # の項目は、利用者の Git 設定で加わる見出し。# で始まる名前のファイルは、先頭に別の種類が付く。
export function parseStatus(text) {
  const entries = [];
  const fields = text.split('\0');
  for (let i = 0; i < fields.length; i++) {
    if (!fields[i]) continue;
    const [type, state, sub] = fields[i].split(' ', 3);
    if (type === '#') continue;
    // 競合の解決は別の操作になるため、ほかのファイルを原因として示さない。
    if (type === 'u') return [];
    if (type === '?') {
      entries.push({ kind: 'untracked', path: fields[i].slice(2) });
      continue;
    }
    const path = fields[i].split(' ').slice(type === '2' ? 9 : 8).join(' ');
    if (type === '2') i++;
    entries.push({ kind: kindOf(state[1], sub), path });
  }
  return entries;
}
// sub は S と、版の変化 C、中の編集 M、中の未登録 U の有無を表す。通常のファイルは N で始まる。
function kindOf(work, sub) {
  if (work === '.') return 'staged';
  if (/[MU]/.test(sub)) return 'inside';
  return sub[1] === 'C' ? 'moved' : 'edited';
}

const nested = (path) => path.endsWith('/');
// .gitignore の書式では、これらの記号を名前の一部と扱わない。
const pattern = (path) => /[*?[\]\\]|^[#!]| $/.test(path);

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
          : '') +
        (rows.some(({ path }) => pattern(path))
          ? '名前に記号がある場合は、除外に書くとき、* ? [ ] \\ と、先頭の # !、末尾の空白の直前に「\\」を付けます。'
          : ''),
    ],
    [
      'edited',
      '編集後に未ステージ',
      () => 'コミットするか、元に戻してください。元に戻すと、編集した内容は消えます。',
    ],
    [
      'inside',
      'サブモジュールの中に未コミットの変更',
      () =>
        'サブモジュールの中で、コミットするか、元に戻してください。元に戻すと、編集した内容は消えます。未登録のファイルは、サブモジュールの中で除外に加えることもできます。サブモジュールの中でコミットした場合は、この案件でもサブモジュールをコミットしてください。',
    ],
    [
      'moved',
      'サブモジュールの版が未ステージ',
      () =>
        'この案件でサブモジュールをコミットするか、git submodule update で登録済みの版に戻してください。',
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
