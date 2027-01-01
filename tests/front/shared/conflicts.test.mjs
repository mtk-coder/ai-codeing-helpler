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
  editLimit: 20, proposal: null, applied: 0, undone: 0, code: false, history: [], request: '20%', previous: null, conditions: {}, ...more,
});
const seen = { created: [], tasks: [], digest: 'D' };
const proposalOf = (...edits) => ({ id: 'X', origin: 'ai', provider: 'Claude', unresolved: [], edits });
const past = (more = {}) => ({
  id: 'R1', at: '2027-01-01T00:00:00Z', origin: 'ai', label: '規約', title: '命名', line: 3, before: '短くする', after: '長くする', ...more,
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
    return result || Response.json(ui.reply?.(body) ?? (body.action === 'check' ? seen : {}));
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
  assert.match(ui.box.textContent, /一度に反映できる変更は20か所まで/);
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
  await ui.wait();
  const gate = Promise.withResolvers();
  ui.fail = (body) => body.action === 'apply' && gate.promise;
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
    state({ findings: [finding('F1', { item: { option: 'request', note: '', selected: true, slots: {} } })], applied: 1, history: [past()], request: '10%' }),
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
  ui.data = state({ comparisonId: 'C2', status: 'clear', findings: [], previous: { rows: [{ part: '割引', applied: true, state: 'gone' }] } });
  await ui.load();
  assert.match(ui.box.textContent, /前回の矛盾はすべて消えました/);
  assert.equal(ui.box.querySelector('[role=status]').textContent, '');
});

const input = (ui, node, value) => {
  node.value = value;
  node.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
};
const noteOf = (ui) => ui.box.querySelectorAll('article')[0].querySelector('textarea');

test('画面へ戻った後の入力も保存し、AI へ送る前にも最新の入力を使う', async (t) => {
  const ui = await panel(t, state());
  const keep = (body) => {
    if (body.action === 'save')
      ui.data = structuredClone({ ...ui.data, findings: ui.data.findings.map((f) => ({ ...f, item: body.items[f.id] ?? f.item })) });
  };
  ui.fail = (body) => keep(body);
  ui.radio(0, 'request').click();
  input(ui, noteOf(ui), '最初の入力');
  // 自動保存を待たずに画面を移っても、取り直す前に保存する。
  await ui.load();
  assert.equal(ui.actions('save').at(-1).items.F1.note, '最初の入力');
  await ui.load();
  // 取り直した後も、表示中の欄への入力と選択が保存される。
  ui.radio(0, 'dismiss').click();
  input(ui, noteOf(ui), '続きの入力');
  ui.button('入力した内容で修正案を作る').click();
  await ui.wait();
  const saved = ui.actions('save').at(-1).items.F1;
  assert.deepEqual([saved.option, saved.note], ['dismiss', '続きの入力']);
  await ui.load();
  assert.equal(noteOf(ui).value, '続きの入力');
});

test('取り直している間の入力と、保存に失敗した入力を、古い内容で上書きしない', async (t) => {
  const old = { option: 'request', note: '保存済み', selected: true, slots: {} };
  const ui = await panel(t, state({ findings: [finding('F1', { item: old })] }));
  const gate = Promise.withResolvers();
  const { fetch } = globalThis;
  globalThis.fetch = async (path, init) => {
    if (init?.method !== 'POST') await gate.promise;
    return fetch(path, init);
  };
  const loading = ui.load();
  await ui.wait();
  input(ui, noteOf(ui), '取得中の入力');
  gate.resolve();
  await loading;
  assert.equal(noteOf(ui).value, '取得中の入力');
  ui.fail = () => Response.json({ error: '保存できません' }, { status: 409 });
  input(ui, noteOf(ui), '保存できない入力');
  await ui.load();
  await ui.load();
  ui.fail = null;
  ui.button('入力した内容で修正案を作る').click();
  await ui.wait();
  assert.equal(ui.actions('save').at(-1).items.F1.note, '保存できない入力');
});

test('サーバーで重ね直した入力は欄に写し、古い文をもとにした入力は今の文を示す', async (t) => {
  const slots = (text, base) => ({ option: 'request', note: '', selected: true, slots: { request: { text, base } } });
  const ui = await panel(t, state({ findings: [finding('F1', { item: slots('古い案', '20%') })] }));
  const box = () => ui.box.querySelectorAll('article textarea')[1];
  assert.equal(box().value, '古い案');
  assert.equal(ui.box.querySelector('.conflict-stale'), null);
  ui.data = state({ findings: [finding('F1', { item: slots('重ねた案', '20%') })] });
  await ui.load();
  assert.equal(box().value, '重ねた案');
  ui.data = state({ findings: [finding('F1', { item: slots('重ねた案', '30%') })] });
  await ui.load();
  assert.match(ui.box.querySelector('.conflict-stale').textContent, /変わる前の文/);
  ui.button('今の文から入力し直す').click();
  assert.equal(box().value, '20%');
  assert.equal(ui.box.querySelector('.conflict-stale'), null);
});

test('消えたと確かめられない矛盾は理由を示し、コードを直す矛盾は残りの手順を示す', async (t) => {
  const rows = [
    { part: '割引', applied: true, state: 'gone', code: true },
    { part: '送料', applied: true, state: 'unknown', reason: '前回と照合の条件が違います（依頼文）。' },
    { part: '端数', applied: false, state: 'remains' },
  ];
  const ui = await panel(t, state({ status: 'clear', findings: [], previous: { rows } }));
  const text = ui.box.textContent;
  assert.match(text, /2件は解消を確認できません/);
  assert.doesNotMatch(text, /すべて消えました/);
  assert.match(text, /消えたかを確認できません\s送料\s前回と照合の条件が違います/);
  assert.match(text, /コードがまだ変わっていません.*この結果の承認へ/);
});

test('増えるタスクと影響するタスクを、承認できる前に件数と名前で示す', async (t) => {
  const ui = await panel(t, state({ proposal: proposalOf(change('1'), change('2', { outside: true })) }));
  const accept = () => ui.button('チェックした変更を反映');
  const box = (i) => ui.box.querySelectorAll('.conflict-output input')[i];
  assert.match(ui.box.textContent, /示した行の外の変更/);
  const gates = [Promise.withResolvers(), Promise.withResolvers()];
  ui.fail = (body) => body.action === 'check' && gates[body.edits.length - 1].promise;
  box(0).click();
  assert.ok(accept().disabled);
  box(1).click();
  await ui.wait();
  // 前の選択の結果が後から届いても、今の選択の確認には使わない。
  gates[0].resolve(Response.json(seen));
  await ui.wait();
  assert.ok(accept().disabled);
  gates[1].resolve(
    Response.json({ created: ['要確認：<b>割引</b>'], tasks: [{ id: 'T', title: '料金', current: true }, { id: 'U', title: '請求' }], digest: 'E' }),
  );
  await ui.wait();
  const impact = ui.box.querySelector('.conflict-impact');
  assert.match(impact.textContent, /タスクが 1件増えます.*要確認：<b>割引<\/b>.*影響するタスク 2件.*料金（いまのタスク）請求/);
  assert.ok(!accept().disabled);
  accept().click();
  await ui.wait();
  assert.equal(ui.actions('apply')[0].impact, 'E');
  // 確かめられないときは承認させず、理由とやり直しを示す。
  ui.fail = () => Response.json({ error: '確認できません' }, { status: 409 });
  box(0).click();
  await ui.wait();
  assert.ok(accept().disabled);
  assert.match(ui.box.querySelector('.conflict-impact').textContent, /反映できません。確認できません/);
  ui.fail = null;
  ui.button('もう一度確かめる').click();
  await ui.wait();
  assert.ok(!accept().disabled);
});

test('反映の記録を後から開き、差分を承認したときだけ元に戻す', async (t) => {
  const ui = await panel(t, state({ status: 'clear', findings: [], history: [past(), past({ id: 'R0', undoneAt: '2027-01-02T00:00:00Z' })] }));
  assert.match(ui.box.querySelector('.conflict-history').textContent, /反映した修正2件元に戻した修正 1件/);
  const backs = () => [...ui.box.querySelectorAll('.conflict-history button')];
  assert.equal(backs().length, 1);
  const plan = { ...past(), kind: 'rule', possible: true, version: 'V', remaining: ['要確認：命名'], impact: seen };
  ui.reply = (body) => (body.action === 'undoCheck' ? plan : {});
  backs()[0].click();
  await ui.wait();
  const area = () => ui.box.querySelector('[aria-label="元に戻す前の確認"]');
  assert.match(area().textContent, /まだ戻していません.*長くする.*短くする.*増えたタスクは消えません.*要確認：命名/);
  const accept = () => ui.button('チェックした修正を元に戻す');
  assert.ok(accept().disabled);
  assert.equal(ui.actions('undo').length, 0);
  ui.button('取り消す').click();
  assert.ok(area().hidden);
  backs()[0].click();
  await ui.wait();
  area().querySelector('input').click();
  accept().click();
  await ui.wait();
  const [sent] = ui.actions('undo');
  assert.deepEqual([sent.recordId, sent.version, sent.impact, sent.approved], ['R1', 'V', 'D', true]);
  // 自動で戻せないときは、理由、変更前と反映後の文、直す画面を示す。
  ui.reply = () => ({ ...past(), kind: 'rule', possible: false, reason: '別の変更が入っています。' });
  backs()[0].click();
  await ui.wait();
  assert.match(area().textContent, /別の変更が入っています.*手で戻すときは.*変更前短くする.*反映後長くする/);
  assert.equal(accept(), undefined);
  assert.match(area().querySelector('a').getAttribute('href'), /^\/ai-rules\.html\?view=rules/);
});

test('一覧を閉じても件数と残っていることを示し、AI の作成中は入力を止める', async (t) => {
  const ui = await panel(t, state({ proposal: proposalOf(change('1')) }));
  const fold = ui.box.querySelector('details.fold');
  const summary = fold.querySelector('summary').textContent;
  assert.match(summary, /矛盾の詳細と直し方2件矛盾が残っています・未反映の修正案 1件・箇所が不明 2件/);
  // 承認と送信の確認は、閉じる一覧の外に置く。
  assert.equal(ui.button('チェックした変更を反映').closest('details'), null);
  assert.equal(ui.button('AI に修正案を作らせる').closest('details'), null);
  ui.radio(0, 'request').click();
  const gate = Promise.withResolvers();
  ui.fail = (body) => body.action === 'preview' && gate.promise;
  ui.button('AI に修正案を作らせる').click();
  ui.button('AI に修正案を作らせる').click();
  await ui.wait();
  assert.equal(ui.actions('preview').length, 1);
  assert.ok(ui.box.querySelector('.conflict-list').disabled);
  assert.ok(ui.button('すべて選ぶ').disabled);
  gate.resolve(Response.json({ endpoint: 'x', payload: { model: 'mock' }, confirmation: 'ok' }));
  await ui.wait();
  assert.ok(!ui.box.querySelector('.conflict-list').disabled);
});

test('取り直している間に保存まで済んだ入力も、先に読んだ古い内容で上書きしない', async (t) => {
  const old = { option: 'request', note: '古い入力', selected: true, slots: {} };
  const ui = await panel(t, state({ findings: [finding('F1', { item: old })] }));
  const gate = Promise.withResolvers();
  const { fetch } = globalThis;
  globalThis.fetch = async (path, init) => {
    if (init?.method !== 'POST') await gate.promise;
    return fetch(path, init);
  };
  const loading = ui.load();
  await ui.wait();
  input(ui, noteOf(ui), '新しい入力');
  ui.window.dispatchEvent(new ui.window.Event('pagehide'));
  await ui.wait();
  assert.equal(ui.actions('save').at(-1).items.F1.note, '新しい入力');
  gate.resolve();
  await loading;
  assert.equal(noteOf(ui).value, '新しい入力');
});
