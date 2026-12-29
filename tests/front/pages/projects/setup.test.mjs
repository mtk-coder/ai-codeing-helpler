import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

test('別案件の候補を拒否して再取得し、用途ごとの選択と未変更キーを保存する', async (t) => {
  const root = new URL('../../../../front/', import.meta.url);
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/projects#sample' });
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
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
  });
  let projectId = 'other';
  let saved;
  const purposes = ['implementation', 'review', 'security', 'test'];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (options.method === 'POST') {
      assert.equal(path, '/api/projects?expectedProjectId=P');
      saved = JSON.parse(options.body);
      return Response.json({});
    }
    if (path.startsWith('/api/design'))
      return Response.json({ documents: [{ id: 'D', type: 'DESIGN', title: '対象外' }] });
    if (path.startsWith('/api/inspection'))
      return Response.json({
        projectId,
        checklists: purposes.map((purpose) => ({ purpose, id: 'C-' + purpose, title: '<img>' })),
      });
    return Response.json({ projectId, rules: [{ id: 'R', title: '規約' }] });
  });
  const { mountSetup } = await import(new URL('pages/projects/setup.js', root));
  const main = dom.window.document.querySelector('main');
  const project = {
    id: 'P',
    defaults: { rules: ['legacy'], checklistIds: { review: null, extra: 1 } },
  };
  const dispose = mountSetup(main, project, (op) => op(async () => true, JSON.stringify));
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  await tick();
  assert.match(main.textContent, /取得できません/);
  assert.equal(main.querySelector('form'), null);
  projectId = 'P';
  main.querySelector('button').click();
  await tick();
  assert.equal(main.querySelector('img'), null);
  assert.doesNotMatch(main.textContent, /対象外/);
  const selects = main.querySelectorAll('select[aria-label]');
  assert.equal(selects.length, 4);
  for (const [index, select] of selects.entries()) {
    assert.equal(select.value, index === 1 ? 'none' : '');
    assert.deepEqual(
      [...select.options].map((o) => o.value),
      ['', 'none', 'C-' + purposes[index]],
    );
    select.value = 'C-' + purposes[index];
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  }
  await main.querySelector('.primary').onclick();
  assert.deepEqual(saved, {
    action: 'update',
    id: 'P',
    defaults: {
      rules: ['legacy'],
      checklistIds: { extra: 1, ...Object.fromEntries(purposes.map((p) => [p, 'C-' + p])) },
    },
  });
  dispose();
});
