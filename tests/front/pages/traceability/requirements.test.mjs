import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { frontPage, root } from '../../../helpers/front.mjs';

const at = '2027-01-02T03:04:05.000Z';
const html = readFileSync(new URL('pages/traceability/traceability.html', root), 'utf8');
const unit = (key, text, lines = [1], more) => ({
  key,
  text,
  code: null,
  lines,
  unclear: false,
  duplicate: false,
  ...more,
});
const row = (id, number, text, more) => ({
  id,
  number,
  code: null,
  text,
  lines: [3],
  present: true,
  state: 'same',
  history: [{ action: 'confirm', at, name: '田中' }],
  ...more,
});
function reply(more = {}) {
  const data = {
    projectId: 'P',
    signer: '田中',
    unreadable: 0,
    specId: 'SPEC-a',
    readable: true,
    shown: 'shown-1',
    candidates: [],
    rest: 0,
    confirmed: [],
    excluded: [],
    withdrawn: [],
    ...more,
  };
  const review = data.confirmed.filter((r) => ['changed', 'missing'].includes(r.state)).length;
  data.specs ??= [
    {
      id: 'SPEC-a',
      title: '貸出の仕様',
      deleted: false,
      confirmed: data.confirmed.length,
      candidates: data.candidates.length + data.rest,
      review,
    },
    { id: 'SPEC-b', title: '<b>別', deleted: false, confirmed: 0, candidates: 1, review: 0 },
  ];
  return data;
}

let count = 0;
async function setup(t, next, url = 'http://localhost/traceability?view=requirements#sample') {
  const dom = frontPage(t, html, url);
  const { document, Event } = dom.window;
  const module = new URL('pages/traceability/requirements.js?' + ++count, root);
  const { mountRequirements } = await import(module);
  const state = { next, posts: [], gets: [] };
  const request = async (path, options) => {
    if (options.method === 'POST') state.posts.push(JSON.parse(options.body));
    else state.gets.push(new URL(path, 'http://localhost').searchParams.get('specId'));
    const value = typeof state.next === 'function' ? await state.next(path, options) : state.next;
    if (value instanceof Error) throw value;
    return value;
  };
  const section = document.getElementById('requirements');
  const view = mountRequirements(section, 'P', request);
  await view.ready;
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const group = (key) => section.querySelector('[data-group=' + key + ']');
  const click = async (text, within = section) => {
    const found = [...within.querySelectorAll('button')].find((b) => b.textContent === text);
    assert.ok(found, text);
    found.click();
    await settle();
  };
  const submit = async () => {
    section
      .querySelector('form')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
  };
  const set = (input, value) => {
    if (typeof value === 'boolean') input.checked = value;
    else input.value = value;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  return { dom, document, section, state, view, group, click, submit, set, settle };
}
const failure = (status, text = '断りました。') => Object.assign(new Error(text), { status });

test('外した行は対象外として送り、結果を候補の場所に示す', async (t) => {
  const { section, state, group, submit, set, document } = await setup(
    t,
    reply({
      candidates: [
        unit('k1', '<img>貸し出せる', [1, 4]),
        unit('k2', '以下は参考', [2], { unclear: true }),
        unit('k3', 'REQ-1 返せる', [3], { duplicate: true }),
      ],
    }),
  );
  assert.equal(section.querySelector('img'), null);
  const boxes = [...section.querySelectorAll('input[type=checkbox]')];
  assert.deepEqual(
    boxes.map((box) => box.checked),
    [true, true, true],
  );
  const save = section.querySelector('form .primary');
  assert.equal(save.textContent, '選んだ3件を確定');
  assert.match(group('candidates').textContent, /1、4行/);
  assert.match(group('candidates').textContent, /同じ番号の行/);
  assert.match(group('candidates').textContent, /未定や要確認/);
  assert.match(section.textContent, /「田中」の名前で記録します/);
  set(boxes[1], false);
  assert.equal(save.textContent, '選んだ2件を確定（外した1件は対象外）');
  assert.ok(section.hasAttribute('data-unsaved'));
  state.next = reply({ confirmed: [row('REQ-1', 'R-1', '貸し出せる')] });
  await submit();
  assert.deepEqual(state.posts, [
    {
      projectId: 'P',
      specId: 'SPEC-a',
      shown: 'shown-1',
      action: 'confirm',
      confirm: ['k1', 'k3'],
      exclude: ['k2'],
    },
  ]);
  const notice = group('candidates').querySelector('[data-notice]');
  assert.equal(notice.textContent, '2件を確定しました。1件を対象外にしました。');
  assert.equal(document.activeElement, notice);
  assert.ok(!section.hasAttribute('data-unsaved'));
});

test('保存に失敗しても、読み込み直しても、別の仕様書を見ても、選択を残す', async (t) => {
  const first = reply({
    candidates: [unit('k1', '貸し出せる'), unit('k2', '参考')],
    confirmed: [row('REQ-1', 'R-1', '返せる', { state: 'missing', lines: [], near: ['k1'] })],
  });
  const { section, state, click, submit, set, settle, document } = await setup(t, first);
  const box = () => section.querySelector('input[value=k2]');
  const target = () => section.querySelector('[data-id="REQ-1"] select');
  set(box(), false);
  set(target(), 'k2');
  const check = () => {
    assert.equal(box().checked, false);
    assert.equal(target().value, 'k2');
    assert.ok(section.hasAttribute('data-unsaved'));
  };
  state.next = failure(409, '表示した後に変わりました。');
  await submit();
  const result = document.activeElement;
  assert.match(result.textContent, /^保存していません。表示した後に/);
  assert.ok(section.querySelector('form').contains(result));
  check();
  state.next = first;
  await click('一覧を読み込み直す', section.querySelector('form'));
  check();
  assert.match(section.querySelector(':scope > [role=status]').textContent, /残しています/);
  state.next = failure(undefined, '切断');
  await submit();
  assert.match(document.activeElement.textContent, /結果を確認できません/);
  const picker = document.getElementById('requirement-spec');
  state.next = reply({ specId: 'SPEC-b', candidates: [unit('k9', '別')] });
  set(picker, 'SPEC-b');
  await settle();
  assert.equal(section.querySelector('input[type=checkbox]').value, 'k9');
  assert.ok(section.hasAttribute('data-unsaved'), '別の仕様書に残る選択も知らせる');
  state.next = first;
  set(picker, 'SPEC-a');
  await settle();
  check();
  // 読み込めなければ、元の仕様書の表示と選択を保つ。
  state.next = failure(409, '読めません。');
  set(picker, 'SPEC-b');
  await settle();
  assert.equal(picker.value, 'SPEC-a');
  check();
  // 別の要件を操作しても、ほかの選択は残る。
  state.next = { ...first, confirmed: [...first.confirmed, row('REQ-2', 'R-2', '探せる')] };
  await click('一覧を読み込み直す');
  state.next = first;
  await click('取り下げ', section.querySelector('[data-group=confirmed] [data-id="REQ-2"]'));
  check();
});

test('対応する文がない要件は、引き継ぎ先を人が選ぶまで送らない', async (t) => {
  const { section, state, click, set, group, document } = await setup(
    t,
    reply({
      candidates: [unit('k1', '延滞は通知する', [1]), unit('k2', '期限は7日とする', [8])],
      confirmed: [
        row('REQ-1', 'R-4', '期限は14日とする', { state: 'missing', lines: [], near: ['k2'] }),
      ],
    }),
  );
  const item = group('review').querySelector('[data-id="REQ-1"]');
  const select = item.querySelector('select');
  assert.equal(select.value, '', '似た文があっても選ばない');
  assert.deepEqual(
    [...select.querySelectorAll('optgroup')].map((g) => [g.label, g.textContent]),
    [
      ['近い位置の候補', '期限は7日とする（8行）'],
      ['ほかの候補（行の順）', '延滞は通知する（1行）'],
    ],
  );
  assert.match(group('candidates').textContent, /対応する文がない要件が1件/);
  await click('引き継ぐ', item);
  assert.equal(state.posts.length, 0);
  assert.equal(document.activeElement, select);
  assert.match(item.textContent, /引き継ぎ先の文を選んでください/);
  set(select, 'k2');
  state.next = reply({ confirmed: [row('REQ-1', 'R-4', '期限は7日とする')] });
  await click('引き継ぐ', item);
  const [{ action, id, key }] = state.posts;
  assert.deepEqual([action, id, key], ['carry', 'REQ-1', 'k2']);
  const notice = group('review').querySelector('[data-notice]');
  assert.match(notice.textContent, /^R-4を、選んだ文で確定しました/);
  assert.equal(document.activeElement, notice);
  assert.ok(!section.hasAttribute('data-unsaved'));
});

test('番号が同じ行の文が変わった要件は、今の文を示して確定し直せる', async (t) => {
  const { state, click, group } = await setup(
    t,
    reply({
      confirmed: [
        row('REQ-1', 'REQ-01', 'REQ-01 貸し出せる', {
          code: 'REQ-01',
          state: 'changed',
          now: unit('k5', 'REQ-01 延滞がなければ貸し出せる', [7]),
        }),
      ],
    }),
  );
  const item = group('review').querySelector('li');
  assert.match(item.textContent, /今の文（7行）.REQ-01 延滞がなければ/);
  state.next = reply();
  await click('選んだ文で確定し直す', item);
  assert.equal(state.posts[0].key, 'k5');
});

test('取り下げ・対象外を戻し、文を消す前に確かめる。結果は操作した行の場所に出す', async (t) => {
  const many = Array.from({ length: 60 }, (_, i) => row('REQ-' + i, 'R-' + i, '要件' + i));
  const first = reply({
    confirmed: many,
    excluded: [row('REQ-x', null, '参考', { present: false, lines: [] })],
    withdrawn: [
      row('REQ-w', 'R-90', '秘密', {
        history: [
          { action: 'withdraw', at, name: null },
          { action: 'confirm', at, name: '田中' },
        ],
      }),
      row('REQ-v', 'R-91', null),
    ],
  });
  const { state, click, group, document } = await setup(t, first);
  assert.equal(group('confirmed').querySelectorAll('li').length, 50);
  await click('続きを表示（残り10件）', group('confirmed'));
  assert.equal(group('confirmed').querySelectorAll('li').length, 60);
  assert.equal(document.activeElement.textContent, 'R-50');
  state.next = { ...first, confirmed: many.filter((r) => r.id !== 'REQ-55') };
  await click('取り下げ', group('confirmed').querySelector('[data-id="REQ-55"]'));
  const lines = [...group('confirmed').querySelectorAll('.requirement-list > li')];
  assert.match(lines[55].textContent, /^R-55を取り下げました/);
  assert.equal(lines[56].dataset.id, 'REQ-56', '開いた続きを閉じない');

  const gone = group('withdrawn').querySelector('[data-id="REQ-v"]');
  assert.match(gone.textContent, /文は消しました/);
  assert.equal(gone.querySelectorAll('button').length, 0);
  const item = group('withdrawn').querySelector('[data-id="REQ-w"]');
  assert.match(item.textContent, /取り下げした日時.*名前なし/);
  assert.match(item.textContent, /これまでの操作 2件/);
  await click('文を消す', item);
  assert.equal(state.posts.length, 1, '確かめるまで送らない');
  assert.match(item.textContent, /元に戻せません/);
  await click('やめる', item);
  assert.equal(document.activeElement.textContent, '文を消す');
  await click('文を消す', item);
  await click('文を消す', item.querySelector('.version-question'));
  assert.equal(state.posts.at(-1).action, 'erase');
  await click('候補に戻す', group('excluded'));
  assert.deepEqual([state.posts.at(-1).action, state.posts.at(-1).id], ['restore', 'REQ-x']);
  assert.match(group('excluded').querySelector('[data-notice]').textContent, /記録を消しました/);
});

test('表示していない候補は確定の対象に含めず、件数を示す', async (t) => {
  const candidates = Array.from({ length: 150 }, (_, i) => unit('k' + i, '要件' + i, [i + 1]));
  const { section, state, click, submit } = await setup(t, reply({ candidates, rest: 7 }));
  const save = () => section.querySelector('form .primary').textContent;
  assert.equal(save(), '選んだ100件を確定');
  assert.match(section.textContent, /表示していない57件は変わらず、候補に残ります/);
  await click('続きを表示（残り50件）');
  assert.equal(save(), '選んだ150件を確定');
  assert.match(section.textContent, /表示していない7件/);
  await click('表示中の選択をすべて外す');
  assert.equal(save(), '外した150件を対象外にする');
  await click('表示中をすべて選ぶ');
  state.next = reply();
  await submit();
  assert.equal(state.posts[0].confirm.length, 150);
});

test('仕様書がない・削除済み・本文を読めない・読めない記録がある場合を示す', async (t) => {
  const { section, state, click, group } = await setup(t, reply({ specId: null, specs: [] }));
  assert.match(section.textContent, /仕様書がまだありません/);
  assert.equal(section.querySelector('a').getAttribute('href'), '/design?view=documents#sample');
  const spec = { id: 'SPEC-a', title: '', confirmed: 1, candidates: 0, review: 1 };
  state.next = reply({
    specs: [{ ...spec, deleted: true }],
    unreadable: 2,
    confirmed: [row('REQ-1', 'R-1', '残る', { state: 'missing', lines: [], near: [] })],
  });
  await click('一覧を読み込み直す');
  assert.match(section.textContent, /名前なし（削除済み）/);
  assert.match(section.textContent, /記録だけが残っています/);
  assert.match(section.textContent, /読めない要件の記録が2件/);
  assert.match(group('review').textContent, /引き継げる候補がありません/);
  assert.equal(group('review').querySelectorAll('select').length, 0);
  state.next = reply({
    readable: false,
    confirmed: [row('REQ-1', 'R-1', '残る', { state: 'unknown', lines: [] })],
  });
  await click('一覧を読み込み直す');
  assert.match(section.textContent, /本文を読めないため/);
  assert.equal(group('confirmed').querySelectorAll('button:not([hidden])').length, 0);
});

test('リンクの仕様書を開き、なければ理由を残して一覧を出す', async (t) => {
  const url = 'http://localhost/traceability?view=requirements&specId=SPEC-b#sample';
  const { section, state, dom } = await setup(
    t,
    (path) => (path.includes('SPEC-b') ? failure(409, '仕様書が見つかりません。') : reply()),
    url,
  );
  assert.deepEqual(state.gets, ['SPEC-b', null]);
  assert.match(section.querySelector(':scope > [role=status]').textContent, /見つかりません/);
  assert.equal(new URL(dom.window.location.href).searchParams.get('specId'), 'SPEC-a');
});

test('タブを選んだときだけ読み込み、画面へ戻っただけでは作り直さない', async (t) => {
  const dom = frontPage(t, html, 'http://localhost/traceability?view=matrix#sample');
  const { document, Event } = dom.window;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (path) => {
    calls.push(path);
    return Response.json(reply({ candidates: [unit('k1', '貸し出せる')] }));
  });
  const nav = document.getElementById('app-nav');
  document.body.dataset.view = 'matrix';
  Object.assign(nav.dataset, { activeProjectId: 'P', projectState: 'ready' });
  await import(new URL('pages/traceability/requirements.js?' + ++count, root));
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  document.dispatchEvent(new Event('ach:project-state'));
  await settle();
  assert.equal(calls.length, 0);
  document.body.dataset.view = 'requirements';
  document.dispatchEvent(new Event('ach:screen'));
  await settle();
  await settle();
  const box = document.querySelector('#requirements input[type=checkbox]');
  box.checked = false;
  box.dispatchEvent(new Event('change'));
  document.dispatchEvent(new Event('ach:project-state'));
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(document.querySelector('#requirements input[type=checkbox]'), box);
  const leave = new Event('beforeunload', { cancelable: true });
  dom.window.dispatchEvent(leave);
  assert.ok(leave.defaultPrevented, '再読み込みの前に確かめる');
});
