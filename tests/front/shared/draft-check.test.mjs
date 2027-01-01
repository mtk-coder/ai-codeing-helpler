import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

test('入力・AI変更・案件の往復・無効化で確認と遅延結果を破棄する', async (t) => {
  const dom = new JSDOM(
    '<div id="app-nav" data-project-state="ready" data-active-project-id="A"></div><details open><form><textarea></textarea></form></details>',
    { url: 'http://localhost/design#sample' },
  );
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      return next(
        spec === '/static/api/client.js'
          ? new URL('../../../front/api/client.js', import.meta.url).href
          : spec,
        ctx,
      );
    },
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
  });
  let check;
  t.after(() => {
    check?.dispose();
    hooks.deregister();
    dom.window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.location;
  });
  const { revised } = await import('../../../front/shared/draft-check.js');
  const one = { before: '甲', after: '甲を追加' };
  const two = { before: '乙', after: '乙の条件' };
  assert.equal(revised('甲と乙', [two, one]), '甲を追加と乙の条件');
  for (const [content, edits] of [
    ['甲', []],
    ['甲甲', [one]],
    ['乙', [one, two]],
    ['甲乙', [one, one]],
    ['甲乙', [one, { before: '甲乙', after: '競合' }]],
  ]) {
    assert.throws(() => revised(content, edits));
  }
  const { mountCheck } = await import('../../../front/shared/draft-check.js');
  let enabled = false,
    broken = false,
    version = '1/1';
  const gate = Promise.withResolvers();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    if (!opts.body) return Response.json({ projectId: 'A', version, enabled });
    const { action } = JSON.parse(opts.body);
    calls.push(action);
    if (action === 'send' && broken) throw new Error('切断');
    if (action === 'send') return gate.promise;
    return Response.json({ confirmation: 'abc', endpoint: 'mock', payload: { model: 'test' } });
  });
  const doc = dom.window.document;
  const nav = doc.querySelector('#app-nav');
  const input = doc.querySelector('textarea');
  check = mountCheck(
    input,
    () => 'A',
    () => true,
    () => ({ content: input.value }),
  );
  const box = doc.querySelector('.draft-check');
  const preview = box.querySelector('button');
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  await tick();
  assert.ok(box.hidden);
  enabled = true;
  await check.refresh();
  assert.ok(!box.hidden);
  assert.deepEqual(calls, []);
  // 待つ間に外側の欄を閉じられても、送信の確認と失敗は開いて示す。
  const fold = doc.querySelector('details');
  const start = async () => {
    preview.click();
    fold.open = false;
    await tick();
    assert.ok(box.querySelector('pre'));
    assert.equal(fold.open, true);
  };
  for (const change of [
    () => input.dispatchEvent(new dom.window.Event('input', { bubbles: true })),
    () => box.querySelector('select').dispatchEvent(new dom.window.Event('change')),
    () => {
      for (const id of ['B', 'A']) {
        nav.dataset.activeProjectId = id;
        nav.dispatchEvent(new dom.window.Event('ach:project-state'));
      }
    },
    () => {
      version = '1/3';
      return check.refresh();
    },
  ]) {
    await start();
    await change();
    await tick();
    assert.equal(box.querySelector('pre'), null);
  }
  assert.ok(!calls.includes('send'));
  await start();
  box.querySelector('[role=status] button').click();
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  gate.resolve(Response.json({ findings: [] }));
  await tick();
  assert.doesNotMatch(box.textContent, /指摘なし/);
  await start();
  broken = true;
  box.querySelector('[role=status] button').click();
  fold.open = false;
  await tick();
  assert.match(box.textContent, /チェックできませんでした。/);
  assert.equal(fold.open, true);
  await start();
  enabled = false;
  await check.refresh();
  assert.ok(box.hidden);
  assert.equal(box.querySelector('pre'), null);
});
