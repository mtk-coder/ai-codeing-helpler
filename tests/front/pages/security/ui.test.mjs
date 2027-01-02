import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

test('検査の入力制限、二重送信防止、エラー非開示と異なるプロジェクトの応答破棄', async (t) => {
  const root = new URL('../../../../front/', import.meta.url);
  const dom = new JSDOM(readFileSync(new URL('pages/security/security.html', root), 'utf8'), {
    url: 'http://localhost/security#fixture-auth',
  });
  const { window } = dom;
  const { document } = window;
  Object.assign(globalThis, { window, document, location: window.location });
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      return next(spec.startsWith('/static/') ? new URL(spec.slice(8), root).href : spec, ctx);
    },
  });
  t.after(() => {
    hooks.deregister();
    window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.location;
  });
  const data = {
    projectId: 'A',
    changeVersions: { 'CHANGE-1': 'a'.repeat(64) },
    checks: { permission: '権限' },
    tables: [{ id: 'T', name: '<img>', items: ['permission'] }],
    signer: '田中',
    results: [],
  };
  const project = {
    name: '合成',
    id: 'A',
    records: [
      { id: 'CHANGE-old', status: 'superseded' },
      { id: 'CHANGE-1', title: '変更', status: 'applied' },
      { id: 'SPEC-1' },
    ],
  };
  const requests = [];
  let active = 'A';
  let delay;
  let resyncs = 0;
  let reply;
  const marker = 'synthetic-body';
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    requests.push({ path, options });
    if (delay?.path === path) {
      const pending = delay;
      delay = undefined;
      await pending.promise;
    }
    if (path === '/api/projects')
      return Response.json({ activeProjectId: active, projects: [project] });
    if (!options.body) return Response.json(data);
    if (reply) return Response.json(await reply());
    return Response.json({ error: marker }, { status: 409 });
  });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const id = (key) => document.getElementById(key);
  const nav = id('app-nav');
  function publish(status) {
    nav.dataset.projectState = status;
    nav.dataset.activeProjectId = status === 'ready' ? 'A' : '';
    nav.dispatchEvent(new window.Event('ach:project-state', { bubbles: true }));
  }
  function hold(path) {
    const pending = Promise.withResolvers();
    delay = { path, promise: pending.promise };
    return pending.resolve;
  }
  document.addEventListener('ach:project-resync', () => {
    resyncs++;
    publish('ready');
  });
  publish('loading');
  await import(new URL('pages/security/ui.js', root));
  assert.equal(requests.length, 0);
  publish('ready');
  await tick();
  assert.equal(id('target').options.length, 2);
  assert.equal(document.querySelector('img'), null);
  id('table').value = 'T';
  id('table').onchange();
  id('target').value = 'CHANGE-1';
  id('target').onchange();
  const code = document.querySelector('textarea');
  const path = document.querySelector('.path');
  code.value = marker;
  path.value = '../oops';
  id('inspect').click();
  assert.match(id('message').textContent, /相対パス/);
  path.value = 'sample.js';
  code.value = 'あ'.repeat(180000);
  id('inspect').click();
  assert.match(id('message').textContent, /512 KiB/);
  assert.equal(requests.length, 3);
  code.value = marker;
  id('inspect').click();
  id('inspect').click();
  assert.equal(document.querySelector('textarea').value, '');
  await tick();
  assert.equal(requests.length, 6);
  for (const { path, options } of requests) {
    assert.ok(['/api/projects', '/api/security'].includes(path));
    assert.equal(options.headers.Authorization, 'Bearer fixture-auth');
    if (!options.body) assert.equal(options.cache, 'no-store');
  }
  assert.deepEqual(JSON.parse(requests[5].options.body), {
    projectId: 'A',
    action: 'inspect',
    tableId: 'T',
    expectedItems: ['permission'],
    expectedChangeVersion: 'a'.repeat(64),
    changeId: 'CHANGE-1',
    blocks: [{ path: 'sample.js', startLine: 1, code: marker }],
  });
  assert.equal(id('workspace').hidden, true);
  assert.doesNotMatch(document.body.innerHTML, /synthetic-body|fixture-auth|CHANGE-1/);
  data.projectId = 'B';
  id('retry').click();
  await tick();
  assert.equal(id('workspace').hidden, true);
  assert.equal(id('project').textContent, '');
  assert.equal(resyncs, 1);
  data.projectId = 'A';
  data.results.push({
    id: 'SEC-a',
    changeId: 'CHANGE-1',
    table: data.tables[0],
    specIds: [],
    checkedAt: '2026-12-01T00:00:00Z',
    needsRecheck: true,
    standing: 'stale',
    latest: true,
    findings: [],
  });
  id('retry').click();
  await tick();
  assert.equal(id('workspace').hidden, false);
  assert.match(id('results').textContent, /要再確認.*候補 0 件/);
  // 送信直前の照合中に切り替わったら、元の ID に戻っても送信しない。
  const release = hold('/api/projects');
  id('table').value = 'T';
  id('table').onchange();
  id('target').value = 'CHANGE-1';
  id('target').onchange();
  document.querySelector('textarea').value = marker;
  document.querySelector('.path').value = 'app.js';
  id('inspect').click();
  publish('switching');
  assert.equal(id('workspace').disabled, true);
  assert.equal(document.querySelector('textarea'), null);
  publish('error');
  release();
  await tick();
  assert.equal(id('workspace').hidden, true);
  assert.equal(requests.filter((r) => r.options.body).length, 1);
  assert.equal(resyncs, 1);
  const releaseData = hold('/api/security');
  publish('ready');
  await tick();
  publish('switching');
  releaseData();
  await tick();
  assert.equal(id('results').textContent, '');
  publish('ready');
  await tick();
  assert.equal(id('workspace').hidden, false);
  active = 'B';
  window.dispatchEvent(new window.Event('focus'));
  assert.equal(id('workspace').disabled, true);
  await tick();
  assert.equal(id('workspace').hidden, true);
  assert.equal(resyncs, 2);
  active = 'A';
  publish('ready');
  await tick();
  window.dispatchEvent(new window.Event('pagehide'));
  assert.equal(id('results').textContent, '');
  assert.equal(document.querySelector('textarea'), null);
  window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
  await tick();
  assert.equal(id('workspace').hidden, false);
  // ナビ通知より先に別タブで切り替わっても、表の保存は行わない。
  id('name').value = marker;
  id('checks').querySelector('input').click();
  active = 'B';
  id('save').click();
  await tick();
  assert.equal(requests.filter((r) => r.options.body).length, 1);
  assert.equal(id('name').value, '');
  assert.equal(resyncs, 3);
  // 検査履歴の応答後に再照合してから表示する。
  active = 'A';
  const finish = hold('/api/security');
  publish('ready');
  await tick();
  active = 'B';
  finish();
  await tick();
  assert.equal(id('results').textContent, '');
  assert.equal(id('workspace').hidden, true);
  active = 'A';
  publish('ready');
  await tick();
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  document.dispatchEvent(new window.Event('visibilitychange'));
  assert.equal(id('workspace').hidden, true);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  active = 'B';
  document.dispatchEvent(new window.Event('visibilitychange'));
  await tick();
  assert.equal(id('workspace').hidden, true);
  assert.equal(id('results').textContent, '');
  assert.equal(resyncs, 4);

  active = 'A';
  publish('ready');
  await tick();
  function enterDraft() {
    id('table').value = 'T';
    id('table').onchange();
    id('target').value = 'CHANGE-1';
    id('target').onchange();
    document.querySelector('.path').value = 'sample.js';
    document.querySelector('textarea').value = marker;
  }
  enterDraft();
  publish('loading');
  publish('loading');
  assert.ok(id('workspace').hidden && id('workspace').disabled);
  assert.equal(document.querySelector('textarea'), null);
  publish('ready');
  await tick();
  assert.equal(document.querySelector('textarea').value, marker);
  const stale = hold('/api/security');
  publish('loading');
  publish('ready');
  await tick();
  publish('switching');
  publish('ready');
  await tick();
  stale();
  await tick();
  assert.equal(document.querySelector('textarea').value, '');
  enterDraft();
  publish('loading');
  publish('error');
  publish('ready');
  await tick();
  assert.equal(document.querySelector('textarea').value, '');
  enterDraft();
  publish('loading');
  delete data.changeVersions['CHANGE-1'];
  publish('ready');
  await tick();
  assert.equal(document.querySelector('textarea').value, '');
  enterDraft();
  assert.equal(id('inspect').disabled, true);
  id('inspect').click();
  assert.equal(requests.filter((r) => r.options.body).length, 1);

  // 件数はサーバーの判定を数え、確認済みにする操作は版と記録の ID だけを送る。
  const row = data.results[0];
  const finding = { path: 'auth.js', line: 1, item: 'permission', reason: '確認' };
  const version = 'b'.repeat(64);
  data.changeVersions['CHANGE-1'] = version;
  data.results = [
    ['found', false, true],
    ['stale', false, false],
    ['carried', false, true],
    ['covered', false, false],
    ['confirmed', false, false],
    ['excluded', true, false],
    ['found', true, true],
  ].map(([standing, latest, confirmable], i) => ({
    ...row,
    id: 'SEC-' + i,
    standing,
    latest,
    confirmable,
    activeChangeId: 'CHANGE-1',
    changeId: standing === 'carried' ? 'CHANGE-old' : 'CHANGE-1',
    unchecked: standing === 'carried' ? ['auth.js'] : [],
    findings: [finding],
    scanned: i ? [{ path: 'auth.js', startLine: 1, endLine: 4 }] : undefined,
    confirmations: i === 3 ? [{ at: '2027-01-02T03:04:05.000Z', name: '田中' }, { at: '2026-01-02T03:04:05.000Z' }] : undefined,
  }));
  publish('loading');
  publish('ready');
  await tick();
  assert.equal(
    id('results-note').textContent,
    '最新の検査で指摘の候補あり 1件・以前の検査に未確認の指摘か要再確認あり 3件',
  );
  const entries = [...id('results').children].reverse().map((node) => node.textContent);
  assert.match(entries[0], /以前の形式です/);
  assert.match(entries[3], /確認済みにした日時：2027.*名前 田中.*すべての記録 2件.*名前の記録なし/s);
  assert.match(entries[1], /要再確認.*解決は未確認.*現在の変更案 CHANGE-1 を.*検査すると/s);
  assert.match(entries[2], /再提案前の変更案に残る指摘.*解決は未確認/s);
  assert.match(entries[3], /検査し直し済み.*auth\.js（1〜4 行）/s);
  for (const i of [3, 4, 5]) assert.doesNotMatch(entries[i], /解決は未確認|確認済みにする/);
  const { prototype } = window.HTMLDialogElement;
  prototype.showModal ??= function () {
    this.open = true;
  };
  prototype.close ??= function () {
    this.open = false;
  };
  const buttons = id('results').querySelectorAll('button');
  assert.equal(buttons.length, 3);
  buttons[2].click();
  assert.match(id('confirm-target').textContent, /SEC-0/);
  assert.match(id('confirm-places').textContent, /auth\.js（1 行目） 権限/);
  assert.match(id('confirm-dialog').textContent, /取り消す操作はありません/);
  assert.match(id('confirm-signer').textContent, /「田中」の名前で記録します.*本人確認はしていません/);
  assert.equal(id('confirm-unchecked').textContent, '');
  id('cancel-confirm').click();
  id('accept-confirm').click();
  assert.equal(requests.filter((r) => r.options.body).length, 1);
  buttons[1].click();
  assert.match(id('confirm-target').textContent, /SEC-2.*CHANGE-1（検査時は CHANGE-old）/);
  assert.match(id('confirm-unchecked').textContent, /検査していません：auth\.js/);
  id('accept-confirm').click();
  await tick();
  assert.deepEqual(JSON.parse(requests.findLast((r) => r.options.body).options.body), {
    projectId: 'A',
    action: 'confirm',
    resultId: 'SEC-2',
    expectedChangeVersion: version,
    expectedItems: ['permission'],
    acceptedUnchecked: ['auth.js'],
  });

  // 検査した場所に、今回の結果と以前から残る記録を分けて示す。
  const outcome = id('outcome');
  const actions = id('outcome-actions');
  const earlier = data.results;
  const show = async () => {
    publish('loading');
    publish('ready');
    await tick();
  };
  async function inspect(results, standing, findings) {
    data.results = results;
    await show();
    enterDraft();
    reply = () => {
      const result = { ...row, id: 'SEC-new', standing, latest: true, findings };
      data.results = [...results, result];
      return result;
    };
    id('inspect').click();
    assert.equal(outcome.textContent, '');
    await tick();
    assert.equal(document.activeElement, outcome);
  }
  async function inspectAgain(path) {
    document.querySelector('textarea').value = marker;
    document.querySelector('.path').value = path;
    id('inspect').click();
    await tick();
  }
  await inspect([], 'ok', []);
  assert.equal(outcome.textContent, '今回の検査：指摘の候補なし');
  assert.equal(actions.children.length, 0);
  assert.equal(id('message').textContent, '検査しました。');
  await inspect([], 'found', [finding, finding]);
  assert.equal(outcome.textContent, '今回の検査：指摘の候補 2件');
  assert.equal(actions.children.length, 1);
  await inspect([], 'stale', []);
  assert.match(outcome.textContent, /^今回の検査：指摘の候補なし（要再確認）$/);
  await inspect(earlier, 'ok', []);
  assert.equal(outcome.getAttribute('role'), 'status');
  assert.match(outcome.textContent, /^今回のほかに、確認が必要な記録が残っています/);
  assert.match(outcome.textContent, /今回の検査：指摘の候補なし/);
  assert.match(outcome.textContent, /今回のほか（全変更案の合計）：指摘あり 3件・要再確認 1件/);
  assert.match(outcome.textContent, /次にすること.*確認済みにする/);
  assert.match(id('message').textContent, /今回のほかに、確認が必要な記録が残っています/);
  assert.doesNotMatch(outcome.textContent + id('message').textContent, /以前の検査/);
  assert.equal(actions.textContent, '残っている4件のうち、一番新しい記録を開く');
  // 見出しの件数の合計と、案内の件数の合計は同じになる。
  const total = (text) => [...text.matchAll(/(\d+)件/g)].reduce((sum, [, n]) => sum + +n, 0);
  assert.equal(total(id('results-note').textContent), total(outcome.textContent));
  let screen;
  document.addEventListener('ach:workflow', (event) => (screen = event.detail));
  actions.querySelector('button').click();
  assert.equal(screen, 'history');
  const focused = document.activeElement.parentElement;
  assert.ok(focused.open && id('results-fold').open);
  assert.match(focused.textContent, /記録 SEC-6/);

  // 復帰時と確認済みにした後は数え直し、残りがなくなれば案内を消す。
  reply = () => {
    data.results = data.results.map((r) => ({ ...r, standing: 'confirmed', confirmable: false }));
    return {};
  };
  focused.querySelector('button').click();
  id('accept-confirm').click();
  assert.equal(outcome.textContent, '');
  await tick();
  assert.equal(outcome.textContent, '今回の検査：指摘の候補なし（人が確認済み）');
  assert.equal(actions.children.length, 0);
  // 変更案や案件を切り替えた後は、以前の対象の件数を残さない。
  await inspect(earlier, 'ok', []);
  await show();
  assert.match(outcome.textContent, /指摘あり 3件/);
  id('target').value = '';
  id('target').onchange();
  assert.equal(outcome.textContent + id('message').textContent, '');
  assert.equal(actions.children.length, 0);
  await show();
  assert.equal(outcome.textContent, '');
  await inspect(earlier, 'ok', []);
  publish('switching');
  assert.equal(outcome.textContent, '');
  assert.equal(actions.children.length, 0);
  await show();
  assert.equal(outcome.textContent, '');

  // 入力の誤りで送信しなかったときは、前回の結果を今回のものとして残さない。
  for (const wrong of ['../x', '']) {
    await inspect(earlier, 'ok', []);
    await inspectAgain(wrong);
    assert.equal(outcome.textContent, '');
    assert.equal(actions.children.length, 0);
    assert.doesNotMatch(id('message').textContent, /検査しました/);
  }

  // 応答待ち中に別のタブへ移っても、戻った後に結果と案内を示す。
  const hide = (hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new window.Event('visibilitychange'));
  };
  const leave = async (respond, back) => {
    data.results = earlier;
    await show();
    enterDraft();
    const pending = Promise.withResolvers();
    reply = () => pending.promise;
    const sent = requests.filter((r) => r.options.body).length;
    id('inspect').click();
    await tick();
    assert.equal(requests.filter((r) => r.options.body).length, sent + 1);
    hide(true);
    if (back) hide(false);
    await tick();
    respond(pending);
    await tick();
    if (!back) hide(false);
    await tick();
  };
  const saved = (pending) => {
    const result = { ...row, id: 'SEC-late', standing: 'ok', latest: true, findings: [] };
    data.results = [...earlier, result];
    pending.resolve(result);
  };
  for (const back of [true, false]) {
    await leave(saved, back);
    assert.match(outcome.textContent, /今回の検査：指摘の候補なし/);
    assert.match(outcome.textContent, /指摘あり 3件・要再確認 1件/);
    assert.match(id('message').textContent, /^検査しました。/);
    assert.equal(document.activeElement, outcome);
    assert.equal(id('target').value, 'CHANGE-1');
    assert.equal(document.querySelectorAll('textarea').length, 1);
    assert.equal(document.querySelector('textarea').value, '');
    await leave((pending) => pending.reject(new Error(marker)), back);
    assert.equal(outcome.textContent, '');
    assert.match(id('message').textContent, /検査の結果を確認できません/);
    await show();
    assert.equal(id('message').textContent, '');
  }
  // 応答待ち中に案件を切り替えたら、元の案件の結果は示さない。
  await leave((pending) => {
    publish('switching');
    publish('ready');
    saved(pending);
  }, true);
  assert.equal(outcome.textContent, '');
});
