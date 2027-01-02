import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import { frontPage, root } from '../../../helpers/front.mjs';

test('用途ごとに表を絞り、該当箇所と理由を送信し再確認時に編集を止める', async (t) => {
  const root = new URL('../../../../front/', import.meta.url);
  const dom = new JSDOM(readFileSync(new URL('pages/inspection/inspection.html', root), 'utf8'), {
    url: 'http://localhost/inspection#abc',
  });
  const { document } = dom.window;
  globalThis.document = document;
  globalThis.location = dom.window.location;
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      return next(spec.startsWith('/static/') ? new URL(spec.slice(8), root).href : spec, ctx);
    },
  });
  t.after(() => {
    hooks.deregister();
    dom.window.close();
    delete globalThis.document;
    delete globalThis.location;
  });
  const table = { id: 'C', title: '<img>', purpose: 'review', items: [{ id: 'I', text: '必須' }] };
  const data = {
    projectId: 'p',
    name: 'プロジェクト',
    targets: [{ id: 'T', hash: 'H', title: '変更' }],
    checklists: [table],
    inspections: [],
  };
  const posts = [];
  let delayed;
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === '/api/projects') {
      assert.equal(options.cache, 'no-store');
      assert.equal(options.headers.Authorization, 'Bearer abc');
      return Response.json({ activeProjectId: 'p' });
    }
    assert.equal(path, '/api/inspection');
    assert.equal(options.headers.Authorization, 'Bearer abc');
    if (!options.body) return delayed?.promise ?? Response.json(data);
    const body = JSON.parse(options.body);
    posts.push(body);
    if (body.changes?.[0]?.text?.length > 10000)
      return Response.json({ error: '容量超過' }, { status: 413 });
    if (body.action === 'select')
      data.inspections.push({
        ...table,
        id: 'R',
        targetId: 'T',
        items: [{ ...table.items[0], status: 'pending' }],
      });
    else if (body.action === 'record') {
      data.inspections[0].needsReview = true;
      data.targets = [];
      table.items = Array.from({ length: 70 }, (_, i) => ({
        id: 'ITEM-' + String(i).padStart(36, '0'),
        text: '項目' + i,
      }));
    } else if (body.action === 'update') table.title = body.title;
    return Response.json({});
  });
  await import(new URL('pages/inspection/ui.js', root));
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  await tick();
  const el = (id) => document.getElementById(id);
  assert.equal(el('table').options.length, 1);
  el('purpose').value = 'review';
  el('purpose').onchange();
  assert.equal(el('table').options.length, 2);
  el('table').value = 'C';
  el('table').onchange();
  assert.equal(el('title').value, '<img>');
  el('start').click();
  await tick();
  assert.equal(posts[0].targetHash, 'H');
  const form = document.querySelector('#history form');
  form.querySelector('select').value = 'fail';
  form.querySelector('input').value = 'a.js:3';
  form.querySelector('textarea').value = '空欄';
  form.querySelector('button').click();
  await tick();
  assert.deepEqual(posts[1], {
    action: 'record',
    projectId: 'p',
    inspectionId: 'R',
    itemId: 'I',
    status: 'fail',
    location: 'a.js:3',
    reason: '空欄',
  });
  assert.equal(document.querySelector('#history select').value, 'fail');
  assert.match(document.querySelector('#history summary').textContent, /未確認 0.*不適合 1/);
  assert.equal(document.querySelector('img'), null);
  el('title').value = '改名';
  el('editor').requestSubmit();
  await tick();
  assert.equal(el('start').disabled, true);
  assert.ok(document.querySelector('#history select').disabled);
  assert.equal(document.querySelector('#history button'), null);
  assert.equal(document.querySelectorAll('#items textarea').length, 70);
  el('title').value = '70項目を改名';
  el('editor').requestSubmit();
  await tick();
  assert.deepEqual(posts[3].changes, []);
  assert.equal(posts[3].items, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(posts[3])) < 4096);
  const area = document.querySelector('#items textarea');
  const base = Buffer.byteLength(
    JSON.stringify({ ...posts[3], changes: [{ id: area.dataset.id, text: '日本語\n' }] }),
  );
  // 旧形式のIDには発行ID分を加算しない。
  const limit = 16777216;
  const exact = '日本語\n' + 'x'.repeat(limit - base);
  area.value = exact + '1';
  el('editor').requestSubmit();
  await tick();
  assert.equal(posts.length, 4);
  assert.ok(el('message').textContent.includes(String(limit + 1)));
  assert.equal(area.value, exact + '1');
  area.value = exact;
  el('editor').requestSubmit();
  await tick();
  assert.equal(Buffer.byteLength(JSON.stringify(posts[4])), limit);
  assert.match(el('message').textContent, /下書き/);
  assert.equal(area.value, exact);
  area.value = '項目0';
  // 表更新後の一覧応答が遅れても切替前の操作を戻さない。
  delayed = Promise.withResolvers();
  el('title').value = '保存済み';
  el('editor').requestSubmit();
  await tick();
  assert.equal(posts.length, 6);
  let resync = 0;
  document.addEventListener('ach:project-resync', () => {
    resync++;
  });
  el('app-nav').dataset.projectState = 'ready';
  el('app-nav').dataset.activeProjectId = 'other';
  document.dispatchEvent(new dom.window.Event('ach:project-state'));
  await tick();
  assert.equal(resync, 1);
  delayed.resolve(Response.json(data));
  el('app-nav').dataset.activeProjectId = 'p';
  document.dispatchEvent(new dom.window.Event('ach:project-state'));
  await tick();
  assert.equal(resync, 1);
  assert.doesNotMatch(el('message').textContent, /保存しました/);
  assert.ok(el('workspace').hidden);
  assert.equal(el('workspace').children.length, 0);
  assert.equal(el('project').textContent, '');
  assert.equal(el('reload').hidden, false);
});

test('別の表で適合し直した対象は、記録を始めた順によらず見出しの要再確認に数えない', async (t) => {
  const dom = frontPage(
    t,
    readFileSync(new URL('pages/inspection/inspection.html', root), 'utf8'),
    'http://localhost/inspection?purpose=review#abc',
  );
  const { document } = dom.window;
  const run = (id, checklistId, status, extra = {}) => ({
    id,
    checklistId,
    title: '表' + checklistId,
    purpose: 'review',
    targetId: 'T',
    targetTitle: '変更',
    needsReview: false,
    items: [{ id: 'I', text: '必須', status }],
    ...extra,
  });
  const deleted = { needsReview: true, targetChange: false, tableChange: 'deleted' };
  const data = {
    projectId: 'p',
    name: '合成',
    targets: [{ id: 'T', hash: 'H', title: '変更' }],
    checklists: [{ id: 'B', title: '表B', purpose: 'review', items: [{ id: 'I', text: '必須' }] }],
    inspections: [
      run('R1', 'B', 'pass'),
      run('R2', 'A', 'fail', deleted),
      run('R3', 'B', 'pass'),
    ],
  };
  t.mock.method(globalThis, 'fetch', async (path) =>
    Response.json(path === '/api/projects' ? { activeProjectId: 'p' } : data),
  );
  const load = async (query) => {
    await import(new URL('pages/inspection/ui.js', root).href + query);
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    return document.getElementById('history-note').textContent;
  };
  assert.equal(await load('?order'), '');
  // 削除した表の記録より後に適合した記録がなければ残す。
  data.inspections.pop();
  assert.equal(await load('?kept'), '要再確認 1件');
});

test('確認の開始と判定に日時と名前を示し、判定を保存するとその場で更新する', async (t) => {
  const dom = frontPage(
    t,
    readFileSync(new URL('pages/inspection/inspection.html', root), 'utf8'),
    'http://localhost/inspection?purpose=review#abc',
  );
  const { document } = dom.window;
  const at = '2027-01-02T03:04:05.000Z';
  const item = (id, status) => ({ id, text: '観点' + id, status, location: 'a', reason: 'b' });
  const data = {
    projectId: 'p',
    name: '合成',
    signer: '田中',
    targets: [{ id: 'T', hash: 'H', title: '変更' }],
    checklists: [],
    inspections: [
      {
        id: 'R', checklistId: 'A', title: '表', purpose: 'review', targetId: 'T', targetTitle: '変更',
        items: [item('I', 'pass'), item('J', 'pending')],
        // 名前を残す前に始めた記録
        signoffs: { started: null, items: { I: null }, history: [] },
      },
    ],
  };
  const stamp = { at, name: '田中' };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === '/api/projects') return Response.json({ activeProjectId: 'p' });
    if (!options.body) return Response.json(data);
    return Response.json({
      signoffs: { started: null, items: { I: null, J: stamp }, history: [{ ...stamp, itemId: 'J', status: 'fail' }] },
    });
  });
  const settle = async () => {
    for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  await import(new URL('pages/inspection/ui.js', root).href + '?signoffs');
  await settle();
  const history = document.getElementById('history');
  assert.match(history.textContent, /確認を始めた日時：日時・名前の記録なし/);
  assert.match(history.textContent, /「田中」の名前で記録します.*本人確認はしていません/);
  const [first, second] = history.querySelectorAll('form');
  assert.match(first.textContent, /判定した日時：日時・名前の記録なし/);
  assert.equal(second.querySelector('.signed').hidden, true);
  assert.equal(history.querySelector('.judgements').hidden, true);
  second.querySelector('select').value = 'fail';
  second.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await settle();
  assert.match(second.textContent, /判定した日時：2027.*名前 田中.*保存しました/);
  assert.match(history.querySelector('.judgements').textContent, /これまでの判定 1件.*名前 田中：不適合「観点J」/);
});

test('確認後に変わった設計資料を示し、その資料へ移れる。読めない控えと消えた資料は理由だけを示す', async (t) => {
  const dom = frontPage(
    t,
    readFileSync(new URL('pages/inspection/inspection.html', root), 'utf8'),
    'http://localhost/inspection?purpose=review#abc',
  );
  const { document } = dom.window;
  const run = (id, materialChange) => ({
    id, checklistId: 'A', title: '表', purpose: 'review', targetId: 'T', targetTitle: '変更',
    needsReview: true, targetChange: false, tableChange: null, materialChange,
    items: [{ id: 'I', text: '観点', status: 'pass', location: 'a', reason: 'b' }],
  });
  const data = {
    projectId: 'p',
    name: '合成',
    targets: [{ id: 'T', hash: 'H', title: '変更' }],
    checklists: [{ id: 'A', title: '表', purpose: 'review', items: [{ id: 'I', text: '観点' }] }],
    inspections: [
      run('R1', { unreadable: true, materials: [] }),
      run('R2', {
        materials: [
          { id: 'DESIGN-1', label: '設計書「<img>」' },
          { id: 'SPEC-1', label: '読めないか削除された仕様書（SPEC-1）', missing: true },
        ],
      }),
    ],
  };
  t.mock.method(globalThis, 'fetch', async (path) =>
    Response.json(path === '/api/projects' ? { activeProjectId: 'p' } : data),
  );
  await import(new URL('pages/inspection/ui.js', root).href + '?materials');
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
  const [second, first] = document.querySelectorAll('#history section');
  assert.match(second.textContent, /関係する設計資料が変わったため、この記録は読み取り専用/);
  assert.doesNotMatch(second.textContent, /対象の変更・削除/);
  const links = second.querySelectorAll('ul a[href*="document="]');
  assert.equal(links.length, 1);
  assert.equal(links[0].textContent, '設計書「<img>」');
  assert.equal(
    links[0].getAttribute('href'),
    '/design?view=documents&document=DESIGN-1#abc',
  );
  assert.match(second.textContent, /読めないか削除された仕様書/);
  assert.match(first.textContent, /設計資料の記録を読めないため/);
  for (const row of [first, second]) assert.match(row.textContent, /再確認用に表と対象を選択/);
});

test('適合の後から以前の記録へ付けた不適合も見出しに数え、判定を保存するとその場で更新する', async (t) => {
  const dom = frontPage(
    t,
    readFileSync(new URL('pages/inspection/inspection.html', root), 'utf8'),
    'http://localhost/inspection?purpose=review#abc',
  );
  const { document } = dom.window;
  const run = (id, status, purpose = 'review') => ({
    id, checklistId: 'A', title: '表', purpose, targetId: 'T', targetTitle: '変更',
    needsReview: false, targetChange: false, tableChange: null, materialChange: null,
    items: [{ id: 'I', text: '観点', status, location: 'a', reason: 'b' }],
  });
  const data = {
    projectId: 'p',
    name: '合成',
    targets: [{ id: 'T', hash: 'H', title: '変更' }],
    checklists: [{ id: 'A', title: '表', purpose: 'review', items: [{ id: 'I', text: '観点' }] }],
    inspections: [run('R1', 'fail'), run('R2', 'pass'), run('R3', 'fail', 'security')],
    lateFailures: ['R1', 'R3'],
  };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === '/api/projects') return Response.json({ activeProjectId: 'p' });
    if (!options.body) return Response.json(data);
    return Response.json({ lateFailures: [] });
  });
  const settle = async () => {
    for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  await import(new URL('pages/inspection/ui.js', root).href + '?late');
  await settle();
  const note = document.getElementById('history-note');
  assert.equal(note.textContent, '不適合あり 1件');
  const [form] = document.querySelectorAll('#history form');
  form.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await settle();
  assert.match(form.textContent, /保存しました/);
  assert.equal(note.textContent, '');
});
