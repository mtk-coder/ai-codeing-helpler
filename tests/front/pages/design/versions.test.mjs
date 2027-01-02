import test from 'node:test';
import assert from 'node:assert/strict';
import { frontPage, root } from '../../../helpers/front.mjs';

const at = '2027-01-02T03:04:05.000Z';
const row = (no, extra = {}) => ({
  no,
  title: '受付',
  digest: 'd' + no,
  saved: at,
  name: '田中',
  erased: null,
  reason: null,
  state: 'kept',
  uses: [],
  ...extra,
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function open(t, reply, options = {}) {
  const dom = frontPage(t, '<main><div></div></main>');
  const { mountVersions, showLines } = await import(new URL('pages/design/versions.js', root));
  const { document } = dom.window;
  const box = document.querySelector('div');
  const state = { current: true, rows: [], erased: [], sent: [], paths: [], reply };
  const mount = (item = { id: 'SPEC-1', title: '受付' }) =>
    mountVersions(box, item, {
      projectId: 'A',
      api: async (path, { method, body }) => {
        state.paths.push(path);
        if (method) state.sent.push(JSON.parse(body));
        const data = state.reply(path, method);
        if (data instanceof Error) throw data;
        return data;
      },
      current: () => state.current,
      onRows: (rows) => state.rows.push(rows.length),
      onErased: (data) => state.erased.push(data.result),
      ...options,
    });
  mount();
  await settle();
  const press = async (label) => {
    const found = [...box.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent) === label,
    );
    assert.ok(found, label);
    found.click();
    await settle();
  };
  return { document, box, state, mount, press, showLines };
}

test('新しい順に日時・名前・使い道を並べ、消した版は理由を示す', async (t) => {
  const rows = [
    row(1, { state: 'erased', erased: at, reason: 'limit', saved: null, name: null }),
    row(2, { state: 'erased', erased: at, reason: 'user', name: null }),
    row(3, {
      title: '<img>',
      uses: [
        { name: '設計書の確認', sure: true },
        { name: '基準の版', sure: false },
      ],
    }),
    row(4),
  ];
  const { box, state } = await open(t, () => ({ rows, odd: 0, recorded: true }));
  const items = [...box.querySelectorAll('li')].map((li) => li.textContent);
  assert.match(items[0], /^第4版 最新.*田中/);
  assert.match(
    items[1],
    /第3版.*この時の名前 <img>設計書の確認に使った版です。基準の版に使った可能性/,
  );
  assert.match(items[2], /第2版 本文なし.*名前なし.*利用者が本文を消しました/);
  assert.match(
    items[3],
    /第1版 本文なし日時・名前の記録なし.*上限を超えたため、本文を自動で消しました/,
  );
  assert.equal(box.querySelector('img'), null);
  const names = [...box.querySelectorAll('li button')].map((b) => b.getAttribute('aria-label'));
  assert.deepEqual(names, ['第4版の本文を見る', '第3版の現在との差を見る', '第3版の本文を消す']);
  assert.equal(box.querySelector('.fold-count').textContent, '4版');
  assert.equal(box.querySelector('.fold-note').textContent, '');
  assert.deepEqual(state.rows, [4]);
});

test('版が多ければ続きを表示し、残りの件数を示す', async (t) => {
  const rows = Array.from({ length: 45 }, (_, i) => row(i + 1));
  const { box, press } = await open(t, () => ({ rows, odd: 0, recorded: true }));
  assert.equal(box.querySelectorAll('li').length, 20);
  await press('続きを表示（残り 25版）');
  await press('続きを表示（残り 5版）');
  assert.equal(box.querySelectorAll('li').length, 45);
});

test('差と本文をその版の中に示し、もう一度押すと閉じる', async (t) => {
  const list = { rows: [row(1), row(2)], odd: 0, recorded: true };
  const changes = [
    { side: '旧', line: 1, text: '任意' },
    { side: '新', line: 1, text: '<b>必須</b>' },
  ];
  const { box, state, press, document } = await open(t, (path) => {
    if (path.includes('versions=')) return list;
    return path.endsWith('version=1')
      ? { no: 1, body: '任意', same: false, changes, partial: false }
      : { no: 2, body: '必須', same: true, changes: [] };
  });
  await press('第1版の現在との差を見る');
  const first = box.querySelectorAll('li')[1];
  assert.match(first.textContent, /第1版から現在までの差.*旧 1行\s任意.*新 1行\s<b>必須/);
  assert.equal(document.activeElement.textContent, '第1版から現在までの差');
  assert.equal(first.querySelector('b'), null);
  assert.equal(first.querySelector('pre').textContent, '任意');
  await press('第1版の現在との差を見る');
  assert.equal(first.querySelector('pre'), null);
  await press('第2版の本文を見る');
  assert.match(box.querySelector('li').textContent, /現在の本文と同じ内容/);
  assert.equal(document.activeElement.getAttribute('aria-label'), '第2版の本文を見る');
  state.reply = () => new Error('本文を正しく読めません。');
  await press('第1版の現在との差を見る');
  assert.equal(document.activeElement.textContent, '本文を正しく読めません。');
  assert.ok(first.contains(document.activeElement));
});

test('本文を消す前に使い道と残り得るものを示し、確かめてから消して結果を版の中に示す', async (t) => {
  const uses = [{ name: '設計書の確認', sure: true }];
  const rows = [row(1, { uses, previous: true }), row(2), row(3)];
  const { box, state, press, document } = await open(t, () => ({ rows, odd: 0, recorded: true }));
  await press('第1版の本文を消す');
  const question = box.querySelector('.version-question');
  assert.match(question.textContent, /設計書の確認に使った版です。/);
  assert.match(question.textContent, /直前の版と比べられなくなります/);
  assert.match(question.textContent, /空き領域、以前の控え.*残ることがあります.*発行元で無効/);
  assert.match(question.textContent, /反映の取り消し、矛盾の修正、AI との照合の記録/);
  assert.match(question.textContent, /取り消し.*元に戻.*消した値が本文に戻る/);
  assert.match(question.textContent, /元に戻せません/);
  assert.equal(document.activeElement.textContent, '第1版の本文を消しますか？');
  await press('やめる');
  assert.equal(box.querySelector('.version-question'), null);
  assert.equal(document.activeElement.getAttribute('aria-label'), '第1版の本文を消す');
  assert.deepEqual(state.sent, []);

  await press('第1版の本文を消す');
  const left = [row(1, { state: 'erased', erased: at, reason: 'user', uses }), row(2), row(3)];
  state.reply = () => ({ result: 'erased', rows: left, odd: 0, recorded: true });
  await press('本文を消す');
  assert.deepEqual(state.sent, [
    {
      projectId: 'A',
      action: 'eraseVersion',
      id: 'SPEC-1',
      no: 1,
      digest: 'd1',
      uses,
      approved: true,
    },
  ]);
  assert.match(state.paths.at(-1), /expectedProjectId=A/);
  assert.match(document.activeElement.textContent, /第1版の本文を消しました.*発行元で無効/);
  assert.ok(box.querySelectorAll('li')[2].contains(document.activeElement));
  assert.deepEqual(state.erased, ['erased']);

  // 失敗したら理由を示し、古い一覧のまま繰り返させない。
  await press('第2版の本文を消す');
  state.reply = () => new Error('表示した後に過去の版が変わりました。');
  await press('本文を消す');
  assert.match(document.activeElement.textContent, /変わりました/);
  assert.equal(box.querySelector('.version-question'), null);
  state.reply = () => ({ rows: left, odd: 0, recorded: true });
  await press('一覧を読み込み直す');
  assert.equal(box.querySelectorAll('li').length, 3);
});

test('壊れた版と、今の本文が残っていないことを、閉じた見出しにも示す', async (t) => {
  const rows = [row(1, { state: 'broken' }), row(2, { state: 'broken' })];
  const { box, state, press } = await open(t, () => ({ rows, odd: 1, recorded: false }));
  assert.equal(box.querySelector('details').open, false);
  const note = box.querySelector('.fold-note');
  assert.equal(note.textContent, '壊れた版 3件・今の本文が版に残っていません');
  assert.ok(note.classList.contains('attention'));
  assert.match(
    box.textContent,
    /空き容量が足りなかった可能性.*控えを作れません.*番号を読めない版が1件/,
  );
  assert.equal(box.querySelector('a').getAttribute('href'), '/settings?view=storage#sample');
  state.reply = () => ({ result: 'restored', rows: [row(1), row(2)], odd: 0, recorded: true });
  await press('第2版の本文を今の資料で直す');
  assert.match(box.querySelector('li').textContent, /今の資料の本文で直しました/);
  assert.equal(box.querySelector('.fold-note').textContent, '');
});

test('読み込みに失敗したか案件の確認と重なったら、理由を示して読み直せる', async (t) => {
  const list = { rows: [row(1)], odd: 0, recorded: true };
  const { box, state, press, document } = await open(t, () => new Error('使用中です。'));
  assert.match(box.textContent, /読み込めませんでした.*使用中です。/);
  state.current = false;
  state.reply = () => list;
  await press('読み込み直す');
  assert.match(document.activeElement.textContent, /作業案件を確認したため/);
  state.current = true;
  await press('読み込み直す');
  assert.equal(box.querySelectorAll('li').length, 1);
  assert.equal(document.activeElement.tagName, 'SUMMARY');
});

test('図の画面では開くまで読まず、保存していない資料には出さない', async (t) => {
  const reply = () => ({ rows: [row(1)], odd: 0, recorded: true });
  const { box, state, mount, document } = await open(t, reply, { eager: false });
  assert.deepEqual(state.paths, []);
  box.querySelector('details').open = true;
  box.querySelector('details').dispatchEvent(new document.defaultView.Event('toggle'));
  await settle();
  assert.equal(state.paths.length, 1);
  mount(null);
  assert.equal(box.childElementCount, 0);
});
