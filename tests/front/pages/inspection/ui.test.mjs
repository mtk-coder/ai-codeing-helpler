import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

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
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/inspection');
    assert.equal(options.headers.Authorization, 'Bearer abc');
    if (!options.body) return Response.json(data);
    const body = JSON.parse(options.body);
    posts.push(body);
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
  assert.match(document.querySelector('summary').textContent, /未確認 0.*不適合 1/);
  assert.equal(document.querySelector('img'), null);
  el('title').value = '改名';
  el('editor').requestSubmit();
  await tick();
  assert.equal(el('start').disabled, true);
  assert.ok(document.querySelector('#history select').disabled);
  assert.equal(document.querySelector('#history button'), null);
  assert.equal(document.querySelectorAll('#items input').length, 70);
  el('title').value = '70項目を改名';
  el('editor').requestSubmit();
  await tick();
  assert.deepEqual(posts[3].changes, []);
  assert.equal(posts[3].items, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(posts[3])) < 4096);
  const title = '表'.repeat(1350);
  el('title').value = title;
  el('editor').requestSubmit();
  await tick();
  assert.equal(posts.length, 4);
  const size = Buffer.byteLength(JSON.stringify({ ...posts[3], title }));
  assert.ok(size > 4096);
  assert.ok(el('message').textContent.includes(String(size)));
  const selector = document.createElement('select');
  selector.id = 'app-project';
  el('app-nav').append(selector);
  selector.dataset.active = 'other';
  await tick();
  assert.ok(el('workspace').hidden);
  assert.equal(el('workspace').children.length, 0);
  assert.equal(el('project').textContent, '');
  assert.equal(el('reload').hidden, false);
});
