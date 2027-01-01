import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

async function load(t) {
  const root = new URL('../../../../front/', import.meta.url);
  const dom = new JSDOM('<main></main>');
  globalThis.document = dom.window.document;
  const hooks = registerHooks({
    resolve(spec, context, next) {
      if (spec.startsWith('/static/')) return next(new URL(spec.slice(8), root).href, context);
      return next(spec, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    dom.window.close();
    delete globalThis.document;
  });
  return (await import(new URL('pages/tasks/branch-tree.js', root))).treeView;
}
const node = (name, parent, fields) => ({
  id: name,
  name,
  parent,
  reason: null,
  same: [],
  either: [],
  unclear: [],
  into: null,
  cut: false,
  commits: [],
  total: 0,
  merges: false,
  ...fields,
});
const commits = (count) =>
  Array.from({ length: count }, (_, i) => ({
    sha: String(i).padStart(40, 'a'),
    subject: '変更 ' + i,
    date: '2026-01-02T03:04:05+09:00',
  }));
const rows = (tree) =>
  [...tree.querySelectorAll('.branch-row:not([hidden])')].map((row) => row.textContent);

test('起点を先頭に、罫線と現在の印だけを付けてブランチ名を並べる', async (t) => {
  const treeView = await load(t);
  const tree = treeView(
    [
      node('fix', 'main'),
      node('alone', null, { reason: 'unrelated' }),
      node('feat/b', 'feat/a'),
      node('feat/a', 'main'),
      node('feat/c', 'feat/b'),
      node('main', null, { reason: 'trunk' }),
    ],
    { label: '一覧', current: 'feat/b', opened: new Set() },
  );
  assert.deepEqual(rows(tree), ['main', '├─feat/a', '│└─* feat/b', '│└─feat/c', '└─fix', 'alone']);
  for (const mark of tree.querySelectorAll('.branch-rail, .branch-name > span'))
    assert.equal(mark.getAttribute('aria-hidden'), 'true');
  const current = tree.querySelectorAll('[aria-current=true]');
  assert.equal(current.length, 1);
  assert.equal(current[0].lastChild.textContent, 'feat/b');
  assert.equal(tree.querySelector('ul ul ul ul .branch-name').lastChild.textContent, 'feat/c');
});

test('押すとコミットと推定の根拠を開き、もう一度押すと閉じて状態を残す', async (t) => {
  const treeView = await load(t);
  const opened = new Set();
  const list = [
    node('main', null, { reason: 'trunk' }),
    node('<img>', 'main', { commits: commits(2), total: 2, merges: true, unclear: ['x'] }),
  ];
  const options = { label: '一覧', opened };
  const tree = treeView(list, options);
  const button = tree.querySelectorAll('.branch-name')[1];
  const detail = tree.querySelector('#' + button.getAttribute('aria-controls'));
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(detail.textContent, '');
  button.click();
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.match(detail.textContent, /分かれた後のコミット（履歴からの推定）/);
  assert.match(detail.textContent, /x と途中まで同じ履歴/);
  assert.match(detail.textContent, /取り込んだ側のコミットは省いています/);
  assert.equal(detail.querySelectorAll('li').length, 2);
  assert.equal(detail.querySelector('code').textContent, 'aaaaaaa');
  // 件名の双方向制御文字が日時に及ばないよう、bdi で区切る。
  assert.equal(detail.querySelector('bdi').textContent, '変更 0');
  assert.equal(detail.querySelector('bdi time'), null);
  assert.equal(detail.querySelector('time').dateTime, '2026-01-02T03:04:05+09:00');
  assert.equal(tree.querySelector('img'), null);
  const again = treeView(list, options);
  assert.equal(again.querySelectorAll('[aria-expanded=true]').length, 1);
  button.click();
  assert.equal(detail.hidden, true);
  assert.equal(opened.size, 0);
});

test('親を決められない理由と、分かれた後のコミットがないことを開いた欄に示す', async (t) => {
  const treeView = await load(t);
  const cases = [
    [{ reason: 'range' }, /分岐元は決められません。取得した履歴が途中まで/],
    [
      { reason: 'range', total: 1, commits: commits(1) },
      /^(?!.*分かれた後のコミット).*ほかのブランチのコミットを含む場合/,
    ],
    [{ reason: 'unrelated', into: 'main' }, /^(?!.*共通の履歴がない).*別の履歴として始まった/],
    [{ reason: 'unrelated' }, /main と共通の履歴がない/],
    [{ reason: 'no-trunk' }, /既定のブランチが見つからない/],
    [{ reason: 'empty' }, /コミットはまだありません/],
    [{ parent: 'main', into: 'main' }, /分かれた後のコミットはありません。.*取り込み済み/],
    [{ parent: 'main', same: ['a', 'b', 'c', 'd'] }, /a、b、c ほか 1 本 と同じコミット/],
    [{ parent: 'main', either: ['a', 'b'], total: 1, commits: commits(1) }, /a、b のいずれか/],
  ];
  const tree = treeView(
    [
      node('main', null, { reason: 'trunk' }),
      ...cases.map(([fields], i) => node('b' + i, null, fields)),
    ],
    { label: '一覧', opened: new Set(cases.map((_, i) => 'b' + i)) },
  );
  for (const [i, [, expected]] of cases.entries()) {
    const button = [...tree.querySelectorAll('.branch-name')].find(
      (b) => b.textContent === 'b' + i,
    );
    const detail = tree.querySelector('#' + button.getAttribute('aria-controls'));
    assert.match(detail.textContent, expected);
  }
});

test('多いコミットは区切り、残りの件数と取得範囲の端を示す', async (t) => {
  const treeView = await load(t);
  const tree = treeView(
    [
      node('main', null, { reason: 'trunk', commits: commits(50), total: 80 }),
      node('old', null, { reason: 'range', commits: commits(1), total: 1, cut: true }),
    ],
    { label: '一覧', opened: new Set(['main', 'old']) },
  );
  const [main, old] = tree.querySelectorAll('.branch-detail');
  assert.equal(main.querySelectorAll('li').length, 20);
  const more = main.querySelector('.branch-more');
  assert.equal(more.textContent, '続きの 30 件を表示');
  globalThis.document.body.append(tree);
  more.click();
  assert.equal(main.querySelectorAll('li').length, 50);
  assert.equal(main.querySelector('.branch-more'), null);
  assert.equal(globalThis.document.activeElement, main.querySelectorAll('li')[20]);
  assert.match(main.textContent, /50 件まで表示しています。ほかに 30 件以上/);
  assert.match(old.textContent, /これより古い履歴は取得していません/);
});

test('起点を名前から選んだときは、起点を開いた欄にその理由を示す', async (t) => {
  const treeView = await load(t);
  const text = (assumed) =>
    treeView([node('main', null, { reason: 'trunk', assumed })], {
      label: '一覧',
      opened: new Set(['main']),
    }).textContent;
  assert.match(text({ head: 'develop' }), /既定のブランチ develop が見つからないため、名前から/);
  assert.match(text({ head: null }), /既定のブランチの記録がないため、名前から/);
  assert.doesNotMatch(text(undefined), /名前から選びました/);
});
