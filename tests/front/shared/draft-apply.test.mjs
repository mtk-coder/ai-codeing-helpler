import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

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
const tick = () => new Promise((resolve) => setImmediate(resolve));

// 提案を1件選んで文案を直した状態にする。hold() の後の状態確認は、release() まで応答を止める。
async function proposal(t) {
  const dom = new JSDOM(
    '<div id="app-nav" data-project-state="ready" data-active-project-id="A"></div><main><form><textarea></textarea></form></main>',
    { url: 'http://localhost/design#sample' },
  );
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    Event: dom.window.Event,
  });
  const nativeEvent = dom.window.Event;
  const { mountCheck } = await import('../../../front/shared/draft-check.js');
  const doc = dom.window.document;
  const state = { projectId: 'A', version: '1/1', enabled: true };
  let gates;
  let down = false;
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    if (opts.body) {
      posts++;
      const finding = { kind: 'missing', location: '1', reason: 'r', example: 'e' };
      return Response.json(
        JSON.parse(opts.body).action === 'send'
          ? { findings: [{ ...finding, before: '甲', after: '甲の追記' }] }
          : { confirmation: 'abc', endpoint: 'mock', payload: { model: 'test' } },
      );
    }
    if (down) throw new TypeError('切断');
    const body = { ...state };
    if (gates) {
      const gate = Promise.withResolvers();
      gates.push(gate);
      await gate.promise;
    }
    return Response.json(body);
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const editor = doc.querySelector('textarea');
  editor.value = '甲/乙';
  const nav = doc.querySelector('#app-nav');
  const check = mountCheck(
    editor,
    () => 'A',
    () => true,
    () => ({ kind: 'DESIGN', content: editor.value }),
    editor,
  );
  t.after(() => {
    check.dispose();
    dom.window.close();
    for (const key of ['window', 'document', 'location']) delete globalThis[key];
  });
  await tick();
  const box = doc.querySelector('.draft-check');
  const button = (text) => [...doc.querySelectorAll('button')].find((b) => b.textContent === text);
  button('送信内容を確認').click();
  await tick();
  button('承認して送信').click();
  await tick();
  const choice = box.querySelector('input[type=checkbox]');
  choice.checked = true;
  choice.dispatchEvent(new nativeEvent('change'));
  const text = box.querySelector('textarea');
  text.value = '直した文案';
  text.dispatchEvent(new nativeEvent('input', { bubbles: true }));
  return {
    doc,
    editor,
    box,
    check,
    state,
    choice,
    text,
    posts: () => posts,
    apply: () => button('選択した提案を反映'),
    notice: () => doc.querySelector('.draft-notice'),
    hold: () => (gates = []),
    held: () => gates.length,
    async release(index) {
      gates[index].resolve();
      await tick();
    },
    pass: () => (gates = undefined),
    setDown: (value) => (down = value),
    async recheck(...states) {
      for (const value of states) {
        nav.dataset.projectState = value;
        nav.dispatchEvent(new nativeEvent('ach:project-state', { bubbles: true }));
        await tick();
      }
    },
    async poll() {
      t.mock.timers.tick(3000);
      await tick();
    },
  };
}
test.after(() => hooks.deregister());

for (const [name, order] of [
  ['反映の確認が先に届く', [0, 1]],
  ['定期の再確認が先に届く', [1, 0]],
])
  test('反映中に定期の再確認が重なっても、内容が同じなら反映する：' + name, async (t) => {
    const s = await proposal(t);
    s.hold();
    s.apply().click();
    await tick();
    await s.poll();
    assert.equal(s.held(), 2);
    for (const index of order) await s.release(index);
    assert.equal(s.editor.value, '直した文案/乙');
    assert.match(s.box.textContent, /下書きに反映しました/);
    assert.equal(s.posts(), 3);
  });

test('反映中と選択中に同じ案件の再確認が入っても、提案を残して反映を続ける', async (t) => {
  const s = await proposal(t);
  await s.recheck('loading', 'ready');
  assert.ok(s.apply());
  assert.equal(s.text.value, '直した文案');
  s.hold();
  s.apply().click();
  await tick();
  const main = s.doc.querySelector('main');
  main.hidden = true;
  await s.recheck('loading');
  await s.release(0);
  assert.equal(s.editor.value, '甲/乙');
  s.pass();
  // 案件の確認が終わっても、画面が入力欄を戻すまでは書き換えない。
  await s.recheck('ready');
  assert.equal(s.editor.value, '甲/乙');
  main.hidden = false;
  await tick();
  await tick();
  assert.equal(s.editor.value, '直した文案/乙');
});

test('反映中に設定の版が変わったら、反映しなかったことと次の操作を示し、文案を残す', async (t) => {
  const s = await proposal(t);
  s.state.version = '1/2';
  s.apply().click();
  await tick();
  assert.equal(s.editor.value, '甲/乙');
  assert.equal(s.apply(), undefined);
  assert.match(s.notice().textContent, /反映していません.*送信内容を確認.*直した文案/s);
  // 下書きを直している間は控えを残し、確認をやり直すと片付ける。
  s.editor.dispatchEvent(new s.doc.defaultView.Event('input', { bubbles: true }));
  assert.match(s.notice().textContent, /直した文案/);
  s.box.querySelector('button').click();
  assert.equal(s.notice().hidden, true);
});

test('反映中に下書きを編集したら、編集を残して反映しなかったことを示す', async (t) => {
  const s = await proposal(t);
  s.hold();
  s.apply().click();
  await tick();
  s.editor.value = '甲/乙と手修正';
  s.editor.dispatchEvent(new s.doc.defaultView.Event('input', { bubbles: true }));
  await s.release(0);
  assert.equal(s.editor.value, '甲/乙と手修正');
  assert.match(s.notice().textContent, /反映していません.*直した文案/s);
});

test('選択中にチェックの設定がオフになっても、直した文案と理由を示す', async (t) => {
  const s = await proposal(t);
  s.state.enabled = false;
  await s.poll();
  assert.equal(s.box.hidden, true);
  assert.equal(s.notice().hidden, false);
  assert.match(s.notice().textContent, /反映していません.*直した文案/s);
});

test('接続が切れて確認できないときは、選択と文案を残して反映をやり直せる', async (t) => {
  const s = await proposal(t);
  s.setDown(true);
  s.apply().click();
  await tick();
  await s.poll();
  assert.equal(s.editor.value, '甲/乙');
  assert.match(s.box.textContent, /確認できないため、反映していません.*もう一度/s);
  assert.ok(s.choice.checked);
  assert.equal(s.text.value, '直した文案');
  s.setDown(false);
  s.apply().click();
  await tick();
  assert.equal(s.editor.value, '直した文案/乙');
  assert.equal(s.posts(), 3);
});
