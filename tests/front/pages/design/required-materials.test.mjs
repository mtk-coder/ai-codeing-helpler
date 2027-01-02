import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frontPage, root } from '../../../helpers/front.mjs';

const phases = [
  { key: 'requirements', name: '要件定義' },
  { key: 'design', name: '設計' },
  { key: 'build', name: '製造' },
  { key: 'test', name: 'テスト' },
];
const need = (id, more) => ({
  ...{ id, phase: 'design', title: id + 'の名前', documentId: null },
  ...{ state: '不足', reason: '割り当てなし', revision: 'r-' + id },
  ...more,
});
const view = (rows = [], more = {}) => ({
  materials: {
    rows: [
      { id: 'DESIGN-1', title: '<img>画面', readable: true },
      { id: 'DESIGN-2', title: '帳票', readable: false },
    ],
  },
  required: { titleLimit: 100, unreadable: 0, phases, rows, ...more },
});

async function open(t, data) {
  const dom = frontPage(t, '<main></main>');
  const { requiredMaterials } = await import(new URL('pages/design/required-materials.js', root));
  const { document } = dom.window;
  const state = { data, sent: [], busy: false, message: '' };
  const made = requiredMaterials({
    label: (row) => '設計書「' + row.title + '」',
    isBusy: () => state.busy,
    async post(fields, place) {
      state.sent.push(fields);
      if (state.next) return state.next;
      place.textContent = state.message;
    },
    async load() {
      if (!state.data) return false;
      made.show(state.data);
      return true;
    },
  });
  const box = made.element;
  document.querySelector('main').append(box);
  if (data) made.show(data);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const button = (text) => [...box.querySelectorAll('button')].find((b) => b.textContent === text);
  const press = async (text) => {
    assert.ok(button(text), text);
    button(text).click();
    await settle();
  };
  const set = (name, value, form = box) => {
    const control = form.querySelector('[name="' + name + '"]');
    control.value = value;
    const type = control.localName === 'select' ? 'change' : 'input';
    control.dispatchEvent(new dom.window.Event(type, { bubbles: true }));
  };
  const submit = async () => {
    box.querySelector('form').requestSubmit();
    await settle();
  };
  const active = () => document.activeElement;
  return { document, box, state, made, press, set, submit, active, button };
}

test('一覧が空なら開いて説明と追加の操作を見せ、足すと続けて次を足せる', async (t) => {
  const { box, state, press, set, submit, active } = await open(t, view());
  assert.ok(box.open);
  // 空のときに閉じても、資料を並べた案件の開閉には影響しない。
  box.querySelector('summary').click();
  const { savedFold } = await import(new URL('shared/fold.js', root));
  assert.deepEqual([box.open, savedFold('design-required-materials')], [false, true]);
  box.open = true;
  assert.match(box.querySelector('summary').textContent, /^必要な資料0件$/);
  assert.match(box.textContent, /足りなくても、判定と作業は止まりません/);
  await press('＋ 必要な資料を足す');
  assert.equal(active().name, 'title');
  await submit();
  assert.match(active().textContent, /名前を入力してください/);
  assert.deepEqual(state.sent, []);
  set('phase', 'design');
  set('title', '画面設計書');
  const choices = [...box.querySelectorAll('[name=document] option')].map((o) => o.textContent);
  assert.deepEqual(choices, ['割り当てない（不足と示す）', '設計書「<img>画面」']);
  set('document', 'DESIGN-1');
  const row = need('NEED-1', {
    title: '画面設計書',
    documentId: 'DESIGN-1',
    state: '確認済み',
    reason: '登録済み',
  });
  state.next = { ...view([row]), done: 'NEED-1' };
  await submit();
  assert.deepEqual(state.sent, [
    { action: 'require', phase: 'design', title: '画面設計書', documentId: 'DESIGN-1' },
  ]);
  assert.equal(active().textContent, '「画面設計書」（設計）を足しました。');
  assert.ok(box.open);
  assert.match(box.querySelector('li').textContent, /画面設計書 確認済み設計書「<img>画面」/);
  assert.equal(box.querySelector('img'), null);
  const form = box.querySelector('form[data-key=new]');
  assert.deepEqual(
    ['phase', 'title', 'document'].map((name) => form.querySelector('[name=' + name + ']').value),
    ['design', '', ''],
  );
});

test('足りない資料があれば開いて件数を示し、割り当て直しと、一覧から外す操作ができる', async (t) => {
  const rows = [
    need('NEED-1', {
      documentId: 'DESIGN-x',
      reason: '割り当てた資料が削除済み',
      advice: '選び直して',
    }),
    need('NEED-2', { phase: 'test', state: '未確認', reason: '割り当てた資料の本文を読めない' }),
  ];
  const { box, state, press, set, submit, active } = await open(t, view(rows, { unreadable: 2 }));
  assert.ok(box.open);
  assert.match(box.querySelector('summary').textContent, /2件不足 1件・未確認 1件$/);
  assert.match(box.textContent, /読めない必要な資料の記録が2件/);
  assert.match(box.querySelector('li').textContent, /削除済み選び直して/);
  assert.deepEqual(
    [...box.querySelectorAll('h3')].map((node) => node.textContent),
    ['設計', 'テスト'],
  );
  await press('直す');
  assert.equal(active().name, 'document');
  assert.match(active().selectedOptions[0].textContent, /今の割り当て（一覧にない資料）/);
  set('document', 'DESIGN-1');
  state.next = { ...view(rows), done: 'NEED-1' };
  await submit();
  assert.deepEqual(state.sent[0], {
    ...{ action: 'require', id: 'NEED-1', revision: 'r-NEED-1' },
    ...{ phase: 'design', title: 'NEED-1の名前', documentId: 'DESIGN-1' },
  });
  assert.match(active().textContent, /保存しました/);
  assert.ok(active().closest('li'));
  await press('直す');
  state.next = { ...view(), done: 'NEED-1' };
  await press('一覧から外す');
  assert.deepEqual(state.sent[1], { action: 'unrequire', id: 'NEED-1', revision: 'r-NEED-1' });
  assert.match(active().textContent, /一覧から外しました。資料は残っています/);
  assert.equal(box.querySelector('li'), null);
});

test('別の画面で変わったり外されたりしても入力を残し、読み込み直して続けられる', async (t) => {
  const { box, state, press, set, submit, active, button } = await open(t, view([need('NEED-1')]));
  await press('直す');
  set('title', '直した名前');
  state.message = '保存していません。表示した後に、別の画面でこの資料が変わりました。';
  await submit();
  assert.match(active().textContent, /^保存していません/);
  state.data = null;
  await press('一覧を読み込み直す');
  assert.equal(box.querySelector('[name=title]').value, '直した名前');
  state.data = view([need('NEED-1', { title: '別の人の名前', revision: 'r2' })]);
  await press('一覧を読み込み直す');
  assert.match(active().textContent, /最新の内容にしました。別の画面と食い違う欄の今の値を、上に/);
  assert.match(box.querySelector('li strong').textContent, /別の人の名前/);
  assert.equal(box.querySelector('[name=title]').value, '直した名前');
  await submit();
  assert.equal(state.sent.at(-1).revision, 'r2');
  // 外された資料の書きかけは、新しい資料として足し直せる。
  state.data = view();
  await press('一覧を読み込み直す');
  assert.match(box.textContent, /別の画面で一覧から外されました/);
  assert.equal(button('一覧から外す'), undefined);
  state.next = { ...view([need('NEED-9')]), done: 'NEED-9' };
  await submit();
  assert.deepEqual(state.sent.at(-1), {
    ...{ action: 'require', phase: 'design', title: '直した名前', documentId: null },
  });
  assert.equal(box.querySelector('form'), null);
  // 通信中は二重に送らない。やめると入力を捨て、元のボタンへ戻る。
  await press('直す');
  state.busy = true;
  const count = state.sent.length;
  await submit();
  assert.equal(state.sent.length, count);
  state.busy = false;
  await press('やめる');
  assert.equal(active().textContent, '直す');
});

test('読み直した後は、触っていない欄を最新にして保存し、食い違う欄は今の値を示す', async (t) => {
  const { box, state, press, set, submit } = await open(t, view([need('NEED-1')]));
  const value = (name) => box.querySelector('[name=' + name + ']').value;
  await press('直す');
  set('title', '直した名前');
  await submit();
  const other = { phase: 'test', documentId: 'DESIGN-1', revision: 'r2' };
  state.data = view([need('NEED-1', other)]);
  await press('一覧を読み込み直す');
  assert.match(box.querySelector('[role=status]').textContent, /変えた欄の入力は残しています/);
  assert.doesNotMatch(box.textContent, /今の値/);
  assert.deepEqual(['phase', 'title', 'document'].map(value), ['test', '直した名前', 'DESIGN-1']);
  await submit();
  const saved = { action: 'require', id: 'NEED-1', title: '直した名前' };
  assert.deepEqual(state.sent.at(-1), { ...saved, ...other });
  // 同じ欄が食い違えば、保存する前に今の値を示す。続けて読み直しても消えない。
  set('phase', 'build');
  const both = { phase: 'design', title: '別の人の名前', documentId: null, revision: 'r3' };
  state.data = view([need('NEED-1', both)]);
  for (let i = 0; i < 2; i++) {
    await submit();
    await press('一覧を読み込み直す');
    assert.match(
      box.querySelector('form').textContent,
      /今の値：工程は設計、名前は「別の人の名前」。このまま保存すると/,
    );
  }
  assert.deepEqual(['phase', 'title', 'document'].map(value), ['build', '直した名前', '']);
  // 別の画面が同じ値にしたら、食い違いではない。
  state.data = view([need('NEED-1', { ...both, phase: 'build', title: '直した名前' })]);
  await submit();
  await press('一覧を読み込み直す');
  assert.doesNotMatch(box.textContent, /今の値/);
});
