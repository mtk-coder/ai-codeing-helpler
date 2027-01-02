import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStatus, unsettledText, UnsettledError } from '../../../app/core/working-tree.mjs';

// 読みやすい「状態 名前」の並びから、Git の v2 形式を作る。
const hash = '0'.repeat(40);
const line = (row, sub = 'N...') => {
  const state = row.slice(0, 2);
  const path = row.slice(3);
  if (state === '??') return '? ' + path;
  const type = /U/.test(state) ? 'u' : /[RC]/.test(state) ? '2' : '1';
  const more = { u: [hash], 2: ['R100'], 1: [] }[type];
  const modes = Array(type === 'u' ? 4 : 3).fill('100644');
  return [type, state.replaceAll(' ', '.'), sub, ...modes, hash, hash, ...more, path].join(' ');
};
const raw = (...list) => parseStatus(list.join('\0') + '\0');
const rows = (...list) => raw(...list.map((row) => (/^(?:\?\?|[ A-Z]{2}) /.test(row) ? line(row) : row)));

test('状態を未登録・編集後・ステージ済みに分け、改名の元の名前を別の変更と数えない', () => {
  assert.deepEqual(
    rows('A  new.txt', ' M edit.txt', 'AM both.txt', ' D gone.txt', 'R  to.txt', 'from.txt', '?? x y.txt', ' M a  b.txt'),
    [
      { kind: 'staged', path: 'new.txt' },
      { kind: 'edited', path: 'edit.txt' },
      { kind: 'edited', path: 'both.txt' },
      { kind: 'edited', path: 'gone.txt' },
      { kind: 'staged', path: 'to.txt' },
      { kind: 'untracked', path: 'x y.txt' },
      { kind: 'edited', path: 'a  b.txt' },
    ],
  );
  assert.deepEqual(parseStatus(''), []);
  // 競合の解決は案内と違う操作になるため、原因を断定しない。
  assert.deepEqual(rows('UU note.txt', '?? a.txt'), []);
});

test('Git の設定で加わる見出し行を読み飛ばし、# で始まる名前のファイルは見落とさない', () => {
  assert.deepEqual(
    raw('# branch.oid ' + hash, '# stash 1', '? #memo', '? # stash 2', line(' M # edit'), line('R  #to'), '# from', line(' M z')),
    [
      { kind: 'untracked', path: '#memo' },
      { kind: 'untracked', path: '# stash 2' },
      { kind: 'edited', path: '# edit' },
      { kind: 'staged', path: '#to' },
      { kind: 'edited', path: 'z' },
    ],
  );
  assert.deepEqual(raw('# stash 1'), []);
  assert.deepEqual(raw('# stash 1', line('UU note.txt')), []);
});

test('状態に合った直し方だけを示し、元に戻すと編集が消えることを伝える', () => {
  const untracked = unsettledText(rows('?? .claude/settings.json'));
  assert.match(untracked, /Git に未登録（1 件）\n・「\.claude\/settings\.json」/);
  assert.match(untracked, /コミットするか、除外に加えて/);
  assert.match(untracked, /\.gitignore.*\.git\/info\/exclude/);
  assert.doesNotMatch(untracked, /元に戻/);
  const edited = unsettledText(rows(' M note.txt'));
  assert.match(edited, /編集後に未ステージ（1 件）\n・「note\.txt」/);
  assert.match(edited, /コミットするか、元に戻して.*編集した内容は消えます/);
  assert.doesNotMatch(edited, /除外|gitignore/);
  // 適用時はステージ済みの変更を原因にしない。計画の開始時だけ示す。
  assert.equal(unsettledText(rows('M  note.txt')), '');
  assert.match(unsettledText(rows('M  note.txt'), { staged: true }), /ステージ済みで未コミット（1 件）/);
});

test('多い場合は先頭5件と残りの件数を示し、途中までしか読めない場合は以上と示す', () => {
  const many = Array.from({ length: 8 }, (_, i) => '?? f' + i);
  const text = unsettledText(rows(...many));
  assert.match(text, /（8 件）/);
  assert.equal(text.match(/^・「/gm).length, 5);
  assert.match(text, /・ほか 3 件/);
  assert.match(unsettledText(rows(...many), { truncated: true }), /（8 件以上）[\s\S]*ほか 3 件以上/);
});

test('改行・制御文字・向きを変える文字を名前の中で見える形にし、案内の行を偽装させない', () => {
  const text = unsettledText(
    rows('?? a\n直し方 全部消す', '?? 日本 語 <b>&.txt', '?? x\u202egnp.exe', '?? back\\slash', '?? t\tb\u2028c'),
  );
  assert.match(text, /「a\\u\{a\}直し方 全部消す」/);
  assert.match(text, /「日本 語 <b>&\.txt」/);
  assert.match(text, /「x\\u\{202e\}gnp\.exe」/);
  assert.match(text, /「back\\\\slash」/);
  assert.match(text, /「t\\u\{9\}b\\u\{2028\}c」/);
  const long = unsettledText(rows('?? ' + 'あ'.repeat(5000)));
  assert.ok(long.length < 800);
  assert.match(long, /…/);
});

test('別の Git リポジトリは除外だけを勧め、実際の除外ファイルの場所を示す', () => {
  const text = unsettledText(rows('?? .claude/worktrees/w1/'), { exclude: 'C:/repo/.git/info/exclude' });
  assert.match(text, /「\.claude\/worktrees\/w1\/」（別の Git リポジトリ）/);
  assert.match(text, /別の Git リポジトリはコミットせず、除外に加えて/);
  assert.match(text, /C:\/repo\/\.git\/info\/exclude/);
  const error = new UnsettledError('前置き', text, '続き');
  assert.ok(error instanceof Error && error.unsettled);
  assert.equal(error.files, text);
  assert.equal(error.message, '前置き\n\n' + text + '\n\n続き');
});

test('サブモジュールは、中の変更と版の違いを分けて直し方を示す', () => {
  const entries = raw(
    line(' M dirty', 'S.M.'),
    line(' M memo', 'S..U'),
    line(' M both', 'SC.U'),
    line(' M moved', 'SC..'),
    line('M  ready', 'S...'),
  );
  assert.deepEqual(
    entries.map(({ kind }) => kind),
    ['inside', 'inside', 'inside', 'moved', 'staged'],
  );
  const text = unsettledText(entries);
  assert.match(text, /サブモジュールの中に未コミットの変更（3 件）/);
  assert.match(text, /サブモジュールの版が未ステージ（1 件）\n・「moved」\n直し方.*git submodule update/);
  assert.doesNotMatch(text, /編集後に未ステージ|ready/);
});

test('除外の書き方で意味が変わる名前だけに、記号の注意を加える', () => {
  for (const path of ['memo[1].txt', 'a*b', 'a?b', '#memo', '!memo', 'tail ', '.claude/[x].md'])
    assert.match(unsettledText(rows('?? ' + path)), /記号.*直前に「\\」/, path);
  for (const path of ['memo.txt', 'a#b!c.txt', '設定 メモ.txt'])
    assert.doesNotMatch(unsettledText(rows('?? ' + path)), /記号/, path);
  assert.doesNotMatch(unsettledText(rows(' M memo[1].txt')), /記号/);
});
