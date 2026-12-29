import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import { checkConsistency } from '../../../../app/services/consistency/check.mjs';

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function setup(t) {
  const root = new URL('../../../../front/', import.meta.url);
  const dom = new JSDOM(readFileSync(new URL('pages/consistency/consistency.html', root), 'utf8'), {
    url: 'http://localhost/consistency#test-secret',
  });
  const { document, location } = dom.window;
  Object.assign(globalThis, { window: dom.window, document, location });
  const hooks = registerHooks({
    resolve(spec, context, next) {
      return next(spec.startsWith('/static/') ? new URL(spec.slice(8), root).href : spec, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    dom.window.close();
    delete globalThis.document;
    delete globalThis.location;
    delete globalThis.window;
  });
  const project = {
    id: 'a',
    name: '<img>',
    documents: [
      { id: 's', type: 'SPEC', title: '入力', content: '\n 拒否 ' },
      { id: 'd', type: 'DESIGN', title: '保存', content: '許可', specIds: ['s'] },
      { id: 'f', type: 'FLOW', title: '分岐', content: '条件', sourceIds: ['d'] },
      { id: 'c', type: 'CLASS', title: '構造', content: '関係', sourceIds: ['d'] },
    ],
  };
  const state = { id: 'a', project, requests: [] };
  t.mock.method(dom.window, 'setInterval', (callback) => {
    state.checkDisplayed = callback;
  });
  const nav = document.getElementById('app-nav');
  function publish(status, id = '') {
    nav.dataset.projectState = status;
    nav.dataset.activeProjectId = id;
    nav.dispatchEvent(new dom.window.Event('ach:project-state', { bubbles: true }));
  }
  publish('ready', 'a');
  let resyncs = 0;
  document.addEventListener('ach:project-resync', () => {
    resyncs++;
    publish('ready', state.navOverride ?? state.id ?? '');
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    state.requests.push({ url, options });
    if (url === '/api/projects') {
      const response = Response.json({
        activeProjectId: state.id,
        projects: [project, { id: 'b', name: '別案件' }],
      });
      if (state.failGet) throw new Error('test-secret');
      await state.holdGet?.();
      return response;
    }
    if (url === '/api/design?projectId=a') return Response.json(project);
    if (url === '/api/design?projectId=b') return Response.json({ documents: [] });
    if (state.error) return Response.json({ error: 'test-secret' }, { status: state.error });
    const result = checkConsistency(project, JSON.parse(options.body));
    await state.wait;
    return Response.json(result);
  });
  await import(new URL('pages/consistency/ui.js?' + encodeURIComponent(t.name), root));
  await tick();
  const find = (selector) => document.querySelector(selector);
  const click = async (selector) => {
    find(selector).click();
    await tick();
  };
  const fill = (selector, value) => {
    const input = find(selector);
    input.value = value;
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };
  return {
    state,
    find,
    click,
    fill,
    publish,
    resyncs: () => resyncs,
    focus: () => dom.window.dispatchEvent(new dom.window.Event('focus')),
  };
}

test('設計書・図からコードへの複数比較と、変更後の根拠を区別する', async (t) => {
  const { state, find, click, fill } = await setup(t);
  await click('#extract');
  assert.match(find('#related').textContent, /分岐/);
  await click('#add');
  fill('fieldset:last-child .from', 'f');
  fill('fieldset:last-child .path', 'src/save.js');
  fill('fieldset:last-child .start', '42');
  fill('fieldset:last-child .number', '42');
  fill('fieldset:last-child .content', '<img>');
  fill('fieldset:last-child .expected', 'return;');
  await click('#compare');
  assert.equal(globalThis.document.querySelectorAll('.different').length, 2);
  assert.match(find('#results').textContent, /42 行目/);
  assert.match(find('#results').textContent, /更新案/);
  assert.match(find('#results li').textContent, /構造/);
  assert.equal(find('img'), null);
  const request = state.requests.findLast((r) => r.options.body);
  const body = JSON.parse(request.options.body);
  assert.equal(body.projectId, 'a');
  assert.equal(body.expectedProjectId, 'a');
  assert.equal(body.checks[0].sourceText, ' 拒否 ');
  assert.equal(body.checks[0].fromLine, 2);
  assert.ok(
    state.requests.every(
      (r) =>
        r.options.headers.Authorization === 'Bearer test-secret' &&
        !r.url.includes('test-secret') &&
        !r.options.body?.includes('test-secret'),
    ),
  );
  state.project.documents[0].content = '変更';
  await click('#again');
  assert.match(find('.stale').textContent, /変更済み/);
  assert.match(find('#results').textContent, /行なし/);
  await click('.remove');
  assert.equal(find('#report').hidden, true);
  fill('.number', '45');
  await click('#compare');
  assert.match(find('#feedback').textContent, /行番号/);
  fill('.number', '43');
  await click('#compare');
  assert.ok(find('.missing'));
  fill('.number', '42');
  fill('.content', 'return;');
  await click('#compare');
  assert.ok(find('.match'));
});

test('遅延した照合結果を入力変更・別プロジェクトへの切替後に表示しない', async (t) => {
  const { state, find, click, fill } = await setup(t);
  await click('#extract');
  let release;
  state.wait = new Promise((resolve) => {
    release = resolve;
  });
  await click('#compare');
  fill('.expected', '新規');
  release();
  await tick();
  assert.equal(find('#results').textContent, '');
  state.wait = new Promise((resolve) => {
    release = resolve;
  });
  await click('#compare');
  state.id = 'b';
  release();
  await tick();
  assert.match(find('#project').textContent, /別案件/);
  assert.match(find('#message').textContent, /仕様書がありません/);
  assert.equal(find('#results').textContent, '');
  assert.equal(find('#checks').textContent, '');
  assert.equal(find('#related').textContent, '');
  state.id = null;
  await click('#reload');
  assert.equal(find('#projects').hidden, false);
  assert.equal(find('#projects').pathname, '/projects');
});

test('関連資料なしでもコードを比較でき、エラー本文を表示しない', async (t) => {
  const { state, find, click, fill } = await setup(t);
  state.project.documents.length = 1;
  state.error = 403;
  await click('#extract');
  assert.match(find('#message').textContent, /認証/);
  state.error = 0;
  await click('#extract');
  assert.match(find('#related').textContent, /関連資料なし/);
  fill('.path', 'sample');
  fill('.content', '拒否');
  state.error = 413;
  await click('#compare');
  assert.match(find('#feedback').textContent, /16 MiB/);
  assert.doesNotMatch(globalThis.document.body.textContent, /test-secret/);
  state.error = 0;
  await click('#compare');
  assert.ok(find('.match'));
});

for (const stage of ['POST', '最終GET']) {
  test(stage + '保留時の切替通知で旧表示と遅延応答を破棄する', async (t) => {
    const { state, find, click, publish } = await setup(t);
    await click('#extract');
    await click('#compare');
    assert.ok(find('.different'));
    const gate = Promise.withResolvers();
    let calls = 0;
    if (stage === 'POST') state.wait = gate.promise;
    else state.holdGet = () => (++calls === 2 ? gate.promise : undefined);
    await click('#again');
    if (stage === '最終GET') assert.equal(calls, 2);
    publish('switching');
    assert.equal(find('#project').textContent, '');
    assert.equal(find('#selection').hidden, true);
    assert.equal(find('#checks').textContent, '');
    assert.equal(find('#related').textContent, '');
    assert.equal(find('#reload').disabled, true);
    publish('error');
    await click('#reload');
    assert.equal(find('#project').textContent, '');
    state.id = 'b';
    publish('ready', 'b');
    await tick();
    gate.resolve();
    await tick();
    assert.equal(find('#app-nav').dataset.activeProjectId, 'b');
    assert.match(find('#project').textContent, /別案件/);
    assert.equal(find('#spec').textContent, '');
    assert.equal(find('#results').textContent, '');
    assert.ok(
      state.requests
        .filter((r) => r.url === '/api/projects')
        .every((r) => r.options.cache === 'no-store'),
    );
  });
}

test('初期資料取得の最終確認待ちに復帰した場合も古い題名を表示しない', async (t) => {
  const { state, find, click, focus, resyncs } = await setup(t);
  const gate = Promise.withResolvers();
  let calls = 0;
  state.holdGet = () => (++calls === 2 ? gate.promise : undefined);
  await click('#reload');
  assert.equal(calls, 2);
  state.id = 'b';
  focus();
  await tick();
  gate.resolve();
  await tick();
  assert.equal(resyncs(), 1);
  assert.equal(find('#app-nav').dataset.activeProjectId, 'b');
  assert.match(find('#project').textContent, /別案件/);
  assert.equal(find('#spec').textContent, '');
});

test('不一致の再同期は一度に限り、確認失敗時も操作を止める', async (t) => {
  const { state, find, click, resyncs, publish } = await setup(t);
  await click('#extract');
  state.id = 'b';
  state.navOverride = 'a';
  await click('#compare');
  assert.equal(resyncs(), 1);
  assert.equal(find('#selection').hidden, true);
  assert.equal(find('#checks').textContent, '');
  assert.equal(state.requests.filter((r) => r.url === '/api/consistency').length, 1);
  state.failGet = true;
  publish('ready', 'b');
  await tick();
  assert.equal(find('#project').textContent, '');
  assert.doesNotMatch(find('#message').textContent, /test-secret/);
  state.failGet = false;
  await click('#reload');
  assert.match(find('#project').textContent, /別案件/);
});

test('復帰時の確認中は入力と結果を外し、同じ対象と資料の入力だけを復元する', async (t) => {
  const { state, find, click, fill, publish, focus } = await setup(t);
  await click('#extract');
  fill('.expected', '確認中の記述');
  await click('#compare');
  publish('loading');
  assert.equal(find('#checks').textContent, '');
  assert.equal(find('#results').textContent, '');
  publish('ready', 'a');
  await tick();
  assert.equal(find('.expected').value, '確認中の記述');
  assert.equal(find('#results').textContent, '');
  state.project.documents[0].content = '変更';
  focus();
  await tick();
  assert.equal(find('.expected'), null);
});

test('題名取得後の最終確認も過去の応答なら表示中の再確認で同期し、非表示では通信しない', async (t) => {
  const { state, find, click, resyncs } = await setup(t);
  await click('#extract');
  await click('#compare');
  const gate = Promise.withResolvers();
  let calls = 0;
  state.holdGet = () => (++calls === 3 ? gate.promise : undefined);
  await click('#again');
  assert.equal(calls, 3);
  state.id = 'b';
  gate.resolve();
  await tick();
  const before = state.requests.length;
  await state.checkDisplayed();
  assert.equal(state.requests.length, before);
  Object.defineProperty(globalThis.document, 'hidden', { value: false });
  await state.checkDisplayed();
  await tick();
  assert.equal(find('#results').textContent, '');
  assert.equal(resyncs(), 1);
  assert.match(find('#project').textContent, /別案件/);
});

test('定期確認中に入力を繰り返しても対象変更を破棄しない', async (t) => {
  const { state, find, click, fill } = await setup(t);
  Object.defineProperty(globalThis.document, 'hidden', { value: false });
  await click('#extract');
  await click('#compare');
  const gate = Promise.withResolvers();
  state.id = 'b';
  state.holdGet = () => gate.promise;
  const reading = state.checkDisplayed();
  for (let i = 1; i <= 50; i++) fill('.expected', 'x'.repeat(i));
  gate.resolve();
  await reading;
  await tick();
  assert.match(find('#project').textContent, /別案件/);
  assert.equal(find('#results').textContent, '');
  assert.equal(find('#checks').textContent, '');
});

test('保留した定期確認を待たずに切り替え、後着の旧応答を無視する', async (t) => {
  const { state, find, click, resyncs } = await setup(t);
  Object.defineProperty(globalThis.document, 'hidden', { value: false });
  await click('#extract');
  await click('#compare');
  const gate = Promise.withResolvers();
  state.holdGet = () => gate.promise;
  const reading = state.checkDisplayed();
  state.holdGet = undefined;
  state.id = 'b';
  await state.checkDisplayed();
  await tick();
  assert.match(find('#project').textContent, /別案件/);
  gate.resolve();
  await reading;
  await tick();
  assert.equal(resyncs(), 1);
  assert.match(find('#project').textContent, /別案件/);
  assert.equal(find('#results').textContent, '');
});

test('定期確認が2件とも遅くても先着した応答を有効にし、3件目を開始しない', async (t) => {
  const { state, find } = await setup(t);
  Object.defineProperty(globalThis.document, 'hidden', { value: false });
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  state.id = 'b';
  const before = state.requests.length;
  state.holdGet = () => first.promise;
  const one = state.checkDisplayed();
  state.holdGet = () => second.promise;
  const two = state.checkDisplayed();
  const three = state.checkDisplayed();
  assert.equal(state.requests.length - before, 2);
  assert.equal(state.requests[before].options.signal.aborted, false);
  state.holdGet = undefined;
  first.resolve();
  await one;
  await tick();
  assert.match(find('#project').textContent, /別案件/);
  second.resolve();
  await Promise.all([two, three]);
});

test('定期確認の期限超過で旧案件を閉じ、再取得の応答も遅れた場合は再び試す', async (t) => {
  const { state, find, click } = await setup(t);
  Object.defineProperty(globalThis.document, 'hidden', { value: false });
  await click('#extract');
  await click('#compare');
  const timers = [];
  t.mock.method(globalThis.window, 'setTimeout', (fn, ms) => {
    timers.push({ fn, ms });
    return timers.length;
  });
  const gate = Promise.withResolvers();
  state.holdGet = () => gate.promise;
  const old = state.checkDisplayed();
  assert.equal(timers[0]?.ms, 6000);
  timers[0].fn();
  assert.equal(find('#results').textContent, '');
  assert.equal(find('#project').textContent, '');
  assert.ok(find('#editor').hidden && find('#selection').hidden);
  const retry = state.checkDisplayed();
  timers[1].fn();
  state.holdGet = undefined;
  state.id = 'b';
  await state.checkDisplayed();
  await tick();
  gate.resolve();
  await Promise.all([old, retry]);
  assert.match(find('#project').textContent, /別案件/);
  assert.equal(find('#results').textContent, '');
});

test('手動再照合で確定した設計名・本文・結果を古い定期確認で消さない', async (t) => {
  const { state, find, click } = await setup(t);
  Object.defineProperty(globalThis.document, 'hidden', { value: false });
  await click('#extract');
  await click('#compare');
  const gate = Promise.withResolvers();
  state.project.records = [{ id: 'd', title: '保存' }];
  state.holdGet = () => gate.promise;
  const old = state.checkDisplayed();
  state.holdGet = undefined;
  state.project.records[0].title = '変更後の設計';
  Object.assign(state.project.documents[1], { title: '変更後の設計', content: '新しい処理' });
  await click('#again');
  assert.match(find('#results').textContent, /新しい処理/);
  gate.resolve();
  await old;
  assert.match(find('#results').textContent, /新しい処理/);
  assert.match(find('.to').textContent, /変更後の設計/);
});

test('同じ対象の新しい確認が完了したら後着の古い題名に戻さない', async (t) => {
  const { state, find } = await setup(t);
  Object.defineProperty(globalThis.document, 'hidden', { value: false });
  const gate = Promise.withResolvers();
  state.project.records = [{ id: 's', title: '旧仕様' }];
  state.holdGet = () => gate.promise;
  const old = state.checkDisplayed();
  state.holdGet = undefined;
  state.project.records[0].title = '新仕様';
  await state.checkDisplayed();
  assert.match(find('#spec').textContent, /新仕様/);
  gate.resolve();
  await old;
  assert.match(find('#spec').textContent, /新仕様/);
});

test('直接改題の検出で結果を消し、再確認用の入力と比較元の根拠を保つ', async (t) => {
  const { state, click, find, fill } = await setup(t);
  Object.defineProperty(globalThis.document, 'hidden', { value: false });
  await click('#extract');
  fill('.expected', '期待値');
  await click('#compare');
  state.project.records = [{ id: 's', title: '新仕様' }];
  Object.assign(state.project.documents[0], { title: '新仕様', content: '変更後' });
  await state.checkDisplayed();
  assert.equal(find('#results').textContent, '');
  assert.match(find('#spec').textContent, /新仕様/);
  assert.equal(find('.expected').value, '期待値');
  await click('#compare');
  assert.ok(find('.stale'));
});

for (const change of ['通知なし切替', '資料改題', '案件改名']) {
  test('最終GETが旧状態を返しても' + change + 'を反映する', async (t) => {
    const { state, find, click, resyncs } = await setup(t);
    await click('#extract');
    await click('#compare');
    const gate = Promise.withResolvers();
    let calls = 0;
    state.holdGet = () => (++calls === 2 ? gate.promise : undefined);
    await click('#again');
    assert.equal(calls, 2);
    if (change === '通知なし切替') state.id = 'b';
    if (change === '案件改名') state.project.name = '改名後';
    if (change === '資料改題') {
      state.project.documents[0].title = '新仕様';
      state.project.documents[1].title = '新設計';
    }
    gate.resolve();
    await tick();
    if (change === '資料改題') {
      assert.match(find('#results').textContent, /新設計/);
      assert.match(find('#spec').textContent, /新仕様/);
      assert.match(find('#related').textContent, /新設計/);
      assert.match(find('.to').textContent, /新設計/);
      assert.match(find('.from').textContent, /新仕様/);
    } else {
      assert.equal(find('#results').textContent, '');
      assert.equal(resyncs(), 1);
      assert.equal(find('#app-nav').dataset.activeProjectId, state.id);
      assert.match(find('#project').textContent, change === '案件改名' ? /改名後/ : /別案件/);
    }
  });
}
