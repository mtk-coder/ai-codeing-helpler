import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

test('切替先の資料・設定を文字列として表示する', async (t) => {
  const root = new URL('../../../../front/', import.meta.url);
  const dom = new JSDOM(readFileSync(new URL('pages/projects/projects.html', root), 'utf8'), {
    url: 'http://localhost/projects#sample',
  });
  const { document } = dom.window;
  globalThis.document = document;
  globalThis.location = dom.window.location;
  const hooks = registerHooks({
    resolve(spec, context, next) {
      if (spec.startsWith('/static/')) return next(new URL(spec.slice(8), root).href, context);
      return next(spec, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    dom.window.close();
    delete globalThis.document;
    delete globalThis.location;
  });
  const projects = [
    {
      id: 'a',
      name: '<img>',
      defaults: { rules: ['r'] },
      records: [
        { id: 'TASK-a', title: '<img>', status: '完了' },
        { id: 'TASK-b', title: '<img>', status: '完了' },
      ],
    },
  ];
  t.mock.method(globalThis, 'fetch', async (path) =>
    Response.json(path === '/api/pages' ? ['/projects'] : { projects, activeProjectId: 'a' }),
  );
  await import(new URL('layouts/nav.js', root));
  const { projectBody } = await import(new URL('pages/projects/ui.js', root));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(document.querySelector('img'), null);
  const buttons = [...document.querySelectorAll('#records button')];
  assert.deepEqual(buttons.map((button) => button.textContent), ['<img>', '<img>']);
  assert.deepEqual(
    buttons.map((button) => document.getElementById(button.getAttribute('aria-describedby')).textContent),
    ['完了 ・ TASK-a', '完了 ・ TASK-b'],
  );
  assert.match(document.querySelector('textarea').value, /rules/);
  assert.equal(document.querySelector('#back').hash, '#sample');
  document.querySelector('#add').click();
  assert.equal(document.querySelector('#trace').hidden, true);
  assert.equal(document.querySelector('textarea').value, '{}');

  await t.test('作成時のUTF-8上限と同長更新のみを許可し、1バイト超では送信しない', () => {
    const create = { action: 'create', name: '甲', directory: '/repo', defaults: { text: 'あ' } };
    create.defaults.text += 'x'.repeat(16777216 - Buffer.byteLength(JSON.stringify(create)));
    const id = 'PROJECT-00000000-0000-4000-8000-000000000001';
    const update = { ...create, action: 'update', id, name: '乙' };
    assert.equal(Buffer.byteLength(projectBody(create)), 16777216);
    assert.equal(Buffer.byteLength(projectBody(update)), 16777216 + 52);
    const short = { ...update, id: '短' };
    assert.equal(
      Buffer.byteLength(projectBody(short)),
      16777216 + Buffer.byteLength(JSON.stringify({ id: '短' })) - 1,
    );
    for (const data of [create, update, short]) {
      assert.throws(() => projectBody({ ...data, name: data.name + 'x' }), /16 MiB/);
    }
  });
});
