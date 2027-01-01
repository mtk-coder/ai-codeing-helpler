import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { frontPage } from '../../helpers/front.mjs';

const option = (value, label, more = {}) => ({ value, label, changes: label + 'と変わる内容', ...more });
const finding = (id, more = {}) => ({
  id, status: 'conflict', part: id + 'の条件', impact: '影響', question: '確認', resolution: '案', reason: '理由',
  sides: [
    { key: 'request', label: 'チャットの指示', name: '依頼', state: 'current', line: 2, endLine: 2, quote: '<b>20%</b>' },
    { label: 'コード', state: 'unknown' },
  ],
  located: false,
  options: [option('request', '指示を直す'), option('spec:S', '仕様書を直す', { disabled: '再照合してください' }), option('dismiss', '矛盾ではない')],
  slots: [{ id: 'request', target: 'request', label: 'チャットの指示', line: 1, endLine: 1, before: '20%' }],
  item: null, applied: false, ...more,
});
const state = (more = {}) => ({
  comparisonId: 'C1', status: 'conflict', enabled: true, findings: [finding('F1'), finding('F2')],
  proposal: null, applied: [], request: '20%', previous: null, conditions: {}, ...more,
});
const change = (id, more = {}) => ({
  id, conflicts: ['F1'], label: 'チャットの指示', title: '依頼', line: 2, before: '20%', after: '10%', reason: '理由', current: true, ...more,
});

async function panel(t, first, options = {}) {
  const { window } = frontPage(t, '<section id="conflicts"></section>');
  for (const name of ['addEventListener', 'Option']) {
    globalThis[name] = name === 'Option' ? window.Option : window.addEventListener.bind(window);
    t.after(() => delete globalThis[name]);
  }
  window.document.elementFromPoint = () => null;
  const ui = { data: first, posts: [], fail: null };
  t.mock.method(globalThis, 'fetch', async (path, init = {}) => {
    if (init.method !== 'POST') return Response.json(ui.data);
    const body = JSON.parse(init.body);
    ui.posts.push({ path, ...body });
    const result = await ui.fail?.(body);
    return result || Response.json(ui.reply?.(body) ?? {});
  });
  const { mountConflicts } = await import('/static/shared/conflicts.js');
  const box = window.document.getElementById('conflicts');
  const mounted = mountConflicts(box, options);
  const load = (taskId = 'T') => mounted.load({ projectId: 'P', taskId });
  await load();
  const button = (text) => [...box.querySelectorAll('button')].find((b) => b.textContent === text);
  const radio = (i, value) => box.querySelectorAll('article')[i].querySelector('input[value="' + value + '"]');
  const actions = (name) => ui.posts.filter((p) => p.action === name);
  const wait = async () => { for (let i = 0; i < 20; i++) await settle(); };
  return Object.assign(ui, { window, box, load, button, radio, actions, wait });
}

test('照合前は出さず、矛盾なし・箇所不明・選べない理由を文字で示す', async (t) => {
  const ui = await panel(t, state({ comparisonId: null, findings: [] }));
  assert.ok(ui.box.hidden);
  ui.data = state({ status: 'clear', findings: [] });
  await ui.load();
  assert.ok(!ui.box.hidden);
  assert.match(ui.box.textContent, /矛盾は見つかりませんでした/);
  assert.equal(ui.button('AI に修正案を作らせる'), undefined);
  ui.data = state();
  await ui.load();
  assert.equal(ui.box.querySelector('b'), null);
  assert.match(ui.box.textContent, /箇所を特定できません/);
  // 確認が要ることは、閉じた詳細の中だけに置かない。
  const warning = ui.box.querySelector('article > .conflict-warning');
  assert.match(warning.textContent, /両方は特定できません/);
  assert.ok(ui.radio(0, 'spec:S').disabled);
  assert.ok(ui.button('入力した内容で修正案を作る').disabled);
});

test('選択と入力を保存し、保存や作成に失敗しても画面に残す', async (t) => {
  const ui = await panel(t, state());
  ui.radio(0, 'dismiss').click();
  const note = ui.box.querySelector('article textarea');
  note.value = '条件が別';
  note.oninput();
  ui.fail = () => Response.json({ error: '保存できません' }, { status: 409 });
  ui.button('入力した内容で修正案を作る').click();
  await ui.wait();
  assert.equal(ui.actions('draft').length, 0);
  assert.match(ui.box.querySelector('[role=status]').textContent, /この画面には残しています/);
  assert.equal(ui.box.querySelector('article textarea').value, '条件が別');
  ui.fail = (body) => body.action === 'draft' && Response.json({ error: '作れません' }, { status: 409 });
  ui.button('入力した内容で修正案を作る').click();
  await ui.wait();
  assert.deepEqual(ui.actions('save').at(-1).items.F1, { option: 'dismiss', note: '条件が別', selected: true, slots: {} });
  assert.match(ui.box.querySelector('[role=status]').textContent, /作れません/);
  assert.equal(ui.box.querySelector('article textarea').value, '条件が別');
  // 画面を離れる直前の入力も送る。
  ui.fail = null;
  const last = ui.box.querySelector('article textarea');
  last.value = '最後の入力';
  last.oninput();
  ui.window.dispatchEvent(new ui.window.Event('pagehide'));
  assert.equal(ui.actions('save').at(-1).items.F1.note, '最後の入力');
});

test('複数をまとめて選べ、Tool がオフなら AI だけを止めて案内する', async (t) => {
  const ui = await panel(t, state({ enabled: false }));
  ui.button('すべて選ぶ').click();
  assert.match(ui.box.textContent, /2件を選択中/);
  assert.ok(ui.button('AI に修正案を作らせる').disabled);
  assert.ok(!ui.button('入力した内容で修正案を作る').disabled);
  assert.match(ui.box.textContent, /propose_conflict_fix がオフ/);
  assert.equal(ui.box.querySelector('a[href^="/settings?view=tools"]').textContent, '設定 → Tool設定');
});

test('承認した変更だけを1回だけ反映し、二重押しと古い変更を止める', async (t) => {
  const ui = await panel(
    t,
    state({ proposal: { id: 'X', origin: 'ai', provider: 'Claude', unresolved: [], edits: [change('1'), change('2'), change('3', { current: false, line: null })] } }),
  );
  const accept = () => ui.button('チェックした変更を反映');
  const boxes = () => [...ui.box.querySelectorAll('.conflict-output input')];
  assert.ok(accept().disabled);
  assert.deepEqual(boxes().map((b) => b.disabled), [false, false, true]);
  boxes()[0].click();
  const gate = Promise.withResolvers();
  ui.fail = () => gate.promise;
  accept().click();
  accept().click();
  await ui.wait();
  assert.equal(ui.actions('apply').length, 1);
  assert.deepEqual(ui.actions('apply')[0].edits, ['1']);
  gate.resolve(Response.json({ error: '対象が変わりました' }, { status: 409 }));
  await ui.wait();
  // 失敗しても、入れたチェックは残す。
  assert.ok(boxes()[0].checked);
  assert.match(ui.box.textContent, /対象が変わりました/);
});

test('送信前に内容と注意を示し、承認するまで送らず、反映後は再照合へ渡す', async (t) => {
  const passed = [];
  const ui = await panel(
    t,
    state({ findings: [finding('F1', { item: { option: 'request', note: '', selected: true, slots: {} } })], applied: [{ ...change('1'), at: '2027-01-01T00:00:00Z', origin: 'ai' }], request: '10%' }),
    { onRecheck: (value) => passed.push(value.request) },
  );
  ui.reply = () => ({ endpoint: 'https://example.test', payload: { model: 'mock' }, confirmation: 'ok', cautions: [{ place: '仕様書', line: 1, name: 'token' }] });
  ui.button('AI に修正案を作らせる').click();
  await ui.wait();
  const send = ui.button('承認して送信');
  assert.ok(send.disabled);
  assert.equal(ui.actions('send').length, 0);
  ui.button('取り消す').click();
  assert.equal(ui.button('承認して送信'), undefined);
  ui.button('直した内容で再照合へ進む').click();
  await ui.wait();
  assert.deepEqual(passed, ['10%']);
  ui.data = state({ comparisonId: 'C2', status: 'clear', findings: [], previous: { rows: [{ part: '割引', applied: true, remains: false }] } });
  await ui.load();
  assert.match(ui.box.textContent, /前回の矛盾はすべて消えました/);
  assert.equal(ui.box.querySelector('[role=status]').textContent, '');
});
