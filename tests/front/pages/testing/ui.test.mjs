import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const html = readFileSync(
  new URL('../../../../front/pages/testing/testing.html', import.meta.url),
  'utf8',
);
const submit = (form) => form.onsubmit({ preventDefault() {} });
const row = {
  id: 'TEST-1',
  title: '<img>',
  kind: 'unit',
  status: 'pending',
  itemId: 'ITEM-1',
  checklistId: 'CHECKLIST-1',
  designId: 'DESIGN-1',
  changeId: 'CHANGE-1',
  specIds: ['SPEC-1'],
  input: null,
  expected: false,
  steps: ['押す'],
  runs: [],
};
async function setup(t, cases = []) {
  globalThis.location = { hash: '#private-value' };
  t.after(() => delete globalThis.location);
  const { start } = await import('../../../../front/pages/testing/ui.js');
  const doc = new JSDOM(html).window.document;
  const get = (selector) => doc.querySelector(selector);
  const table = {
    id: row.checklistId,
    title: '入力',
    purpose: 'test',
    items: [{ id: row.itemId, text: '空欄' }],
  };
  const db = {
    activeProjectId: 'A',
    projects: ['A', 'B'].map((id) => ({
      id,
      name: id,
      records: [row.changeId, row.designId, 'SPEC-1']
        .map((id) => ({ id, title: id }))
        .concat({ id: 'CHANGE-old', status: 'superseded' }),
    })),
  };
  const posts = [];
  const paths = [];
  const nav = get('#app-nav');
  function publish(state = 'ready', id = db.activeProjectId) {
    nav.dataset.projectState = state;
    nav.dataset.activeProjectId = state === 'ready' ? (id ?? '') : '';
    nav.dispatchEvent(new doc.defaultView.Event('ach:project-state', { bubbles: true }));
  }
  publish();
  const mock = { db, get, posts, paths, cases, doc, publish, resyncs: 0 };
  doc.addEventListener('ach:project-resync', () => {
    mock.resyncs++;
    if (mock.resyncs < 3) publish('ready', mock.staleNav ?? db.activeProjectId);
  });
  await start(doc, async (path, options) => {
    paths.push(path);
    if (path === '/api/projects') {
      assert.equal(options.cache, 'no-store');
      return mock.projectWait ?? structuredClone(db);
    }
    if (options?.method === 'POST') {
      const body = JSON.parse(options.body);
      posts.push({ path, body });
      if (mock.write) return mock.write;
      if (mock.failure) throw mock.failure;
      if (path === '/api/testing/generate') {
        cases.push(row);
        return { cases: [row] };
      }
      return { status: 'passed' };
    }
    const projectId = db.activeProjectId;
    if (path.startsWith('/api/inspection?'))
      return {
        projectId,
        checklists: [{ ...table, purpose: 'review' }, { ...table, deleted: true }, table],
      };
    if (mock.wait) return mock.wait;
    return { projectId, cases: projectId === 'A' ? cases : [] };
  });
  return mock;
}

test('有効な観点と変更案のみを選び、3種別を一度だけ生成する', async (t) => {
  const { get, posts, paths } = await setup(t);
  const form = get('#generate');
  const f = form.elements;
  assert.equal(f.changeId.length, 1);
  assert.equal(f.checklistId.length, 1);
  f.title.value = '保存';
  f.precondition.value = '未入力';
  f.steps.value = ' 押す\n\n確認';
  f.input.value = 'null';
  f.expected.value = 'false';
  for (const box of f.kind) box.checked = true;
  await Promise.all([submit(form), submit(form)]);
  assert.deepEqual(posts, [
    {
      path: '/api/testing/generate',
      body: {
        projectId: 'A',
        changeId: row.changeId,
        designId: row.designId,
        selectedItems: [{ itemId: row.itemId, checklistId: row.checklistId }],
        scenarios: [
          {
            itemId: row.itemId,
            title: '保存',
            precondition: '未入力',
            steps: ['押す', '確認'],
            input: null,
            expected: false,
            kinds: ['unit', 'integration', 'regression'],
          },
        ],
      },
    },
  ]);
  assert.equal(get('.case').open, true);
  assert.equal(get('strong').textContent, '<img>');
  assert.equal(get('img'), null);
  assert.ok(paths.includes('/api/testing?projectId=A'));
  assert.ok(!paths.join('').includes('private-value'));
});

test('設計からの取り込み、JSONとUTF-8上限、実測値の二重送信防止', async (t) => {
  const { get, posts } = await setup(t);
  const form = get('#generate');
  form.elements.importDesign.click();
  assert.ok(get('#manual').disabled);
  await submit(form);
  assert.ok(!('scenarios' in posts[0].body));
  const record = get('.case form');
  record.elements.actual.value = '{';
  await submit(record);
  assert.match(record.textContent, /JSON で入力/);
  record.elements.actual.value = JSON.stringify('あ'.repeat(5600000));
  await submit(record);
  assert.match(record.textContent, /16 MiB/);
  record.elements.actual.value = 'false';
  await Promise.all([submit(record), submit(record)]);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1], {
    path: '/api/testing/record',
    body: { projectId: 'A', caseId: row.id, actual: false },
  });
});

test('要再確認では追加記録を許さず、過去の例外・差分・原因と修正案を残す', async (t) => {
  const { get } = await setup(t, [
    {
      ...row,
      needsReview: true,
      runs: [
        { status: 'passed', actual: false },
        { status: 'failed', error: '例外' },
        {
          status: 'failed',
          actual: { b: 0 },
          diff: [
            { path: ['a'], expected: null, missing: true },
            { path: ['b'], unexpected: true, actual: 0 },
          ],
          cause: '原因',
          suggestion: '対策',
        },
      ],
    },
  ]);
  assert.equal(get('.case form'), null);
  assert.equal(get('.badge').textContent, '要再確認');
  assert.equal(get('#cases-note').textContent, '要再確認 1件');
  assert.equal(get('.runs-fold .fold-note').textContent, '失敗 2件');
  assert.match(get('.runs').textContent, /成功/);
  assert.match(get('.runs').textContent, /実行例外：例外/);
  assert.match(
    get('article').textContent,
    /\["a"\][\s\S]*null[\s\S]*欠落[\s\S]*余分な項目[\s\S]*原因候補：原因修正案：対策/,
  );
});

test('条件が未確認のケースは、一覧とケースを閉じた見出しにも示す', async (t) => {
  const proposal = { incomplete: true, reason: '境界値がありません', sources: [] };
  const { get } = await setup(t, [
    { ...row, proposal },
    { ...row, id: 'TEST-2', status: 'failed' },
  ]);
  assert.equal(get('#cases-note').textContent, '失敗 1件・条件が未確認 1件');
  const notes = Array.from(
    get('#cases').querySelectorAll('.case > summary .fold-note'),
    (el) => el.textContent,
  );
  assert.deepEqual(notes.sort(), ['', '条件が未確認']);
});

test('未選択と切替直後は旧ケースを消し、旧フォームの送信を止める', async (t) => {
  const { db, get, posts } = await setup(t, [row]);
  const record = get('.case form');
  record.elements.actual.value = 'null';
  db.activeProjectId = 'B';
  await submit(record);
  await new Promise(setImmediate);
  assert.equal(get('.case'), null);
  assert.match(get('#project').textContent, /B/);
  await submit(record);
  assert.equal(posts.length, 0);
  db.activeProjectId = null;
  await get('#reload').onclick();
  await new Promise(setImmediate);
  assert.equal(get('#projects').hidden, false);
  assert.equal(get('#workspace').hidden, true);
});

test('古い一覧の遅延応答と応答喪失後の再送を防ぐ', async (t) => {
  const mock = await setup(t, [row]);
  const { get, db, posts } = mock;
  const pending = Promise.withResolvers();
  mock.wait = pending.promise;
  const old = get('#reload').onclick();
  await Promise.resolve();
  mock.wait = null;
  db.activeProjectId = 'B';
  await get('#reload').onclick();
  await new Promise(setImmediate);
  pending.resolve({ projectId: 'A', cases: [row] });
  await old;
  assert.equal(get('.case'), null);
  db.activeProjectId = 'A';
  await get('#reload').onclick();
  await new Promise(setImmediate);
  mock.failure = new Error('private-value');
  const record = get('.case form');
  record.elements.actual.value = '0';
  await submit(record);
  await submit(record);
  assert.equal(posts.length, 1);
  assert.equal(get('.case'), null);
  assert.match(get('#status').textContent, /履歴を確認/);
  assert.doesNotMatch(get('main').textContent, /private-value/);
});

test('A の一覧応答を保留中に別タブで B に切り替えても、表示直前に破棄しナビと同期する', async (t) => {
  const mock = await setup(t, [row]);
  const { get, db, posts } = mock;
  const pending = Promise.withResolvers();
  mock.wait = pending.promise;
  const loading = get('#reload').onclick();
  await new Promise(setImmediate);
  db.activeProjectId = 'B';
  mock.wait = null;
  pending.resolve({ projectId: 'A', cases: [row] });
  await loading;
  await new Promise(setImmediate);
  assert.equal(mock.resyncs, 1);
  assert.equal(get('#app-nav').dataset.activeProjectId, 'B');
  assert.match(get('#project').textContent, /B/);
  assert.equal(get('.case'), null);
  await get('#reload').onclick();
  assert.equal(mock.resyncs, 1);
  assert.equal(posts.length, 0);
});

test('送信直前にナビが切替を始めたら、失敗・再取得が完了するまで操作できない', async (t) => {
  const mock = await setup(t, [row]);
  const { get, publish, posts } = mock;
  const pending = Promise.withResolvers();
  mock.projectWait = pending.promise;
  const form = get('.case form');
  form.elements.actual.value = 'false';
  const sending = submit(form);
  publish('switching');
  assert.equal(get('#workspace').hidden, true);
  pending.resolve(mock.db);
  await sending;
  publish('error');
  assert.equal(get('.case'), null);
  assert.equal(get('#reload').disabled, true);
  publish('loading');
  assert.equal(get('#workspace').hidden, true);
  publish();
  await new Promise(setImmediate);
  assert.ok(get('.case'));
  await submit(form);
  assert.equal(posts.length, 0);
});

test('復帰時に不一致が残っても再同期を繰り返さず、旧ケースを停止する', async (t) => {
  const mock = await setup(t, [row]);
  const { doc, get, db } = mock;
  mock.staleNav = 'A';
  db.activeProjectId = 'B';
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('focus'));
  assert.equal(get('#workspace').inert, true);
  await new Promise(setImmediate);
  assert.equal(mock.resyncs, 1);
  assert.equal(get('.case'), null);
  assert.equal(get('#workspace').hidden, true);
  mock.staleNav = null;
  await get('#reload').onclick();
  await new Promise(setImmediate);
  assert.match(get('#project').textContent, /B/);
});

test('復帰時は最新の照合が済むまで送信せず、旧照合の成功で操作を解除しない', async (t) => {
  const mock = await setup(t, [row]);
  const { doc, get, posts } = mock;
  const first = Promise.withResolvers(),
    second = Promise.withResolvers();
  const focus = () => doc.defaultView.dispatchEvent(new doc.defaultView.Event('focus'));
  const form = get('.case form');
  form.elements.actual.value = 'false';
  mock.projectWait = first.promise;
  focus();
  mock.projectWait = second.promise;
  focus();
  first.resolve(mock.db);
  await new Promise(setImmediate);
  assert.ok(get('#workspace').inert);
  await submit(form);
  assert.equal(posts.length, 0);
  second.reject(new Error());
  await new Promise(setImmediate);
  assert.equal(get('.case'), null);
  assert.ok(get('#workspace').hidden);
});

const settle = () => new Promise(setImmediate);
function holdBeforeRecord(mock, value) {
  const form = mock.get('.case form');
  form.elements.actual.value = value;
  const pending = Promise.withResolvers();
  mock.projectWait = pending.promise;
  const saving = submit(form);
  mock.projectWait = null;
  assert.ok(mock.get('#workspace').inert);
  const snapshot = structuredClone(mock.db);
  return async (fail = false) => {
    if (fail) pending.reject(new Error('切断'));
    else pending.resolve(snapshot);
    await saving;
  };
}

test('送信先の確認中に復帰したら未送信と示し、古い照合の成否にかかわらず明示操作だけで記録する', async (t) => {
  const mock = await setup(t, [row]);
  const { get, posts, publish } = mock;
  const value = '{"calls": 0}';
  for (const fail of [false, true]) {
    const release = holdBeforeRecord(mock, value);
    publish('loading');
    publish();
    await settle();
    const notice = get('#status').textContent;
    assert.match(notice, /未送信/);
    assert.equal(get('.case[open] textarea').value, value);
    await release(fail);
    assert.equal(get('#status').textContent, notice);
    assert.equal(get('.case[open] textarea').value, value);
    assert.equal(posts.length, 0);
  }
  const form = get('.case form');
  await Promise.all([submit(form), submit(form)]);
  assert.deepEqual(posts, [
    {
      path: '/api/testing/record',
      body: { projectId: 'A', caseId: row.id, actual: { calls: 0 } },
    },
  ]);
  assert.equal(get('.case textarea').value, '');
  assert.doesNotMatch(get('#status').textContent, /未送信/);
});

test('送信先の取得失敗は POST 後の保存結果不明と区別する', async (t) => {
  const mock = await setup(t, [row]);
  await holdBeforeRecord(mock, '0')(true);
  assert.equal(mock.posts.length, 0);
  assert.match(mock.get('#status').textContent, /未送信/);
  assert.doesNotMatch(mock.get('#status').textContent, /保存結果/);
});

test('タブ復帰では未完成の実測値をケースごとに照合し、並び替え後も元の欄だけに戻す', async (t) => {
  const mock = await setup(t, [row, { ...row, id: 'TEST-2' }]);
  const { doc, get, publish, cases, posts } = mock;
  const fields = () => Array.from(doc.querySelectorAll('.case textarea'), (f) => f.value);
  const partial = '  {"calls":';
  get('.case textarea').value = partial;
  publish('loading');
  publish('loading');
  assert.ok(get('#workspace').inert);
  assert.deepEqual(fields(), []);
  cases.reverse();
  publish();
  await settle();
  assert.deepEqual(fields(), ['', partial]);
  assert.equal(get('.case[open] textarea').value, partial);
  assert.equal(posts.length, 0);
  await get('#reload').onclick();
  assert.deepEqual(fields(), ['', '']);
});

test('条件変更・失効・ケース差替え・案件切替後は同じ欄に古い値を戻さない', async (t) => {
  const mock = await setup(t, [row]);
  const { get, publish, cases, db } = mock;
  for (const change of [
    { expected: true },
    { conditionsHash: 'new' },
    { id: 'TEST-2' },
    { needsReview: true },
  ]) {
    const release = holdBeforeRecord(mock, '123');
    publish('loading');
    cases[0] = { ...row, ...change };
    publish();
    await settle();
    await release();
    assert.equal(mock.posts.length, 0);
    assert.doesNotMatch(get('#status').textContent, /復元しました/);
    assert.equal(get('.case textarea')?.value, change.needsReview ? undefined : '');
    cases[0] = row;
    publish();
    await settle();
    assert.equal(get('.case textarea').value, '');
  }
  const release = holdBeforeRecord(mock, '456');
  publish('loading');
  db.activeProjectId = 'B';
  mock.wait = { projectId: 'B', cases: [row] };
  publish();
  await settle();
  await release();
  assert.equal(mock.posts.length, 0);
  assert.doesNotMatch(get('#status').textContent, /復元しました/);
  assert.equal(get('.case textarea').value, '');
});

test('遅れた復帰応答は照合後の新しい入力を上書きしない', async (t) => {
  const mock = await setup(t, [row]);
  const { get, publish } = mock;
  get('.case textarea').value = '1';
  const old = Promise.withResolvers();
  mock.wait = old.promise;
  publish('loading');
  publish();
  await settle();
  mock.wait = null;
  publish('loading');
  publish();
  await settle();
  assert.equal(get('.case textarea').value, '1');
  get('.case textarea').value = '2';
  old.resolve({ projectId: 'A', cases: [row] });
  await settle();
  assert.equal(get('.case textarea').value, '2');
});

for (const lost of [false, true]) {
  test(
    '送信中の復帰では実測値を再送せず、' +
      (lost ? '応答喪失後に明示的な再取得を待つ' : '成功後に送信済みの値を破棄する'),
    async (t) => {
      const mock = await setup(t, [row]);
      const { get, publish, posts } = mock;
      const write = Promise.withResolvers();
      mock.write = write.promise;
      const form = get('.case form');
      form.elements.actual.value = 'false';
      const saving = submit(form);
      await settle();
      publish('loading');
      publish();
      await settle();
      assert.equal(get('.case'), null);
      assert.ok(get('#reload').disabled);
      await submit(form);
      if (lost) write.reject(new Error('切断'));
      else write.resolve({ status: 'passed' });
      await saving;
      await settle();
      if (lost) {
        publish('loading');
        publish();
        await settle();
        assert.equal(get('.case'), null);
        assert.match(get('#status').textContent, /履歴を確認/);
        await get('#reload').onclick();
      }
      assert.equal(get('.case textarea').value, '');
      assert.equal(posts.length, 1);
    },
  );
}
