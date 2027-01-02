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

// editable でない画面（規約・観点表）は本文欄を渡さない。send で止めると送信の応答を待つ状態になる。
// それ以外は、提案を1件選んで文案を直した状態にする。hold() の後の状態確認は、release() まで応答を止める。
async function proposal(t, { editable = true, send } = {}) {
  const dom = new JSDOM(
    '<div id="app-nav" data-project-state="ready" data-active-project-id="A"></div><main><form><textarea></textarea><input></form></main>',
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
  const kept = [];
  let down = false;
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    if (opts.body) {
      posts++;
      if (send && JSON.parse(opts.body).action === 'send') {
        const refused = await send.promise;
        if (refused) return Response.json({ error: refused }, { status: 409 });
      }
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
      kept.push(gate);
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
    () => ({ kind: editable ? 'DESIGN' : 'RULE', content: editor.value }),
    editable ? editor : undefined,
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
  const text = box.querySelector('textarea');
  if (choice) {
    choice.checked = true;
    choice.dispatchEvent(new nativeEvent('change'));
    text.value = '直した文案';
    text.dispatchEvent(new nativeEvent('input', { bubbles: true }));
  }
  return {
    doc,
    editor,
    box,
    check,
    state,
    choice,
    text,
    posts: () => posts,
    button,
    main: doc.querySelector('main'),
    apply: () => button('選択した提案を反映'),
    notice: () => doc.querySelector('.draft-notice'),
    hold: () => (gates = []),
    held: () => gates.length,
    async release(index) {
      kept[index].resolve();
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

for (const [name, act] of [
  ['別の資料を開く・保存する', (s) => s.check.reset()],
  ['確認をやり直す', (s) => s.button('送信内容を確認').click()],
])
  test('反映中に' + name + 'と、前の資料の控えを後から出さない', async (t) => {
    const s = await proposal(t);
    s.hold();
    s.apply().click();
    await tick();
    s.pass();
    act(s);
    s.editor.value = '別の資料';
    await s.release(0);
    await tick();
    assert.equal(s.notice().hidden, true);
    assert.equal(s.editor.value, '別の資料');
  });

test('反映を押して控えを示すと理由へ移り、閉じると本文へ戻る', async (t) => {
  const s = await proposal(t);
  s.state.version = '1/2';
  s.apply().focus();
  s.apply().click();
  await tick();
  assert.match(s.doc.activeElement.textContent, /反映していません/);
  s.button('控えを閉じる').click();
  assert.equal(s.doc.activeElement, s.editor);
});

test('再確認で提案を取り下げても、ほかの欄の入力位置を奪わない', async (t) => {
  const s = await proposal(t);
  const title = s.doc.querySelector('form > input');
  title.focus();
  s.state.version = '1/2';
  await s.poll();
  assert.match(s.notice().textContent, /直した文案/);
  assert.equal(s.doc.activeElement, title);
});

for (const editable of [true, false]) {
  const kind = editable ? '設計書' : '規約・観点表';
  test('AIチェック中に画面へ戻っても、送信済みの結果を示す：' + kind, async (t) => {
    const send = Promise.withResolvers();
    const s = await proposal(t, { editable, send });
    s.main.hidden = true;
    await s.recheck('loading');
    assert.match(s.box.textContent, /AIチェック中/);
    send.resolve();
    await tick();
    assert.doesNotMatch(s.box.textContent, /不足機能/);
    await s.recheck('ready');
    s.main.hidden = false;
    await tick();
    await tick();
    assert.match(s.box.textContent, /不足機能の可能性/);
    assert.equal(s.posts(), 3);
  });

  test('AIチェック中に設定が変わったら、送信済みであることと理由だけを示す：' + kind, async (t) => {
    const send = Promise.withResolvers();
    const s = await proposal(t, { editable, send });
    s.state.version = '1/2';
    await s.poll();
    assert.match(s.notice().textContent, /結果を表示していません.*済んでいる可能性/s);
    send.resolve();
    await tick();
    assert.match(s.notice().textContent, /変わったため.*送信は済んでいます/s);
    assert.doesNotMatch(s.box.textContent, /不足機能/);
    assert.equal(s.apply(), undefined);
    assert.equal(s.posts(), 3);
  });
}

for (const [message, expected] of [
  ['AIへの送信は済んでいます。設定が変わったため、結果を表示しません。', /送信は済んでいます。/],
  ['内容や設定が変わりました。もう一度確認してください。', /済んでいる可能性/],
])
  test('AIの処理中に設定が変わり、送信を断られた理由を区別する：' + message, async (t) => {
    const send = Promise.withResolvers();
    const s = await proposal(t, { send });
    s.state.version = '1/2';
    send.resolve(message);
    await tick();
    assert.match(s.notice().querySelector('p').textContent, expected);
  });

test('AIチェックの直後に接続が切れても、届いた結果を捨てない', async (t) => {
  const send = Promise.withResolvers();
  const s = await proposal(t, { send });
  s.setDown(true);
  await s.poll();
  send.resolve();
  await tick();
  assert.match(s.box.textContent, /不足機能の可能性/);
});

for (const editable of [true, false])
  for (const [name, before] of [
    ['すぐ開く', () => {}],
    [
      '入力の通知が先に届く',
      (s) => s.editor.dispatchEvent(new s.doc.defaultView.Event('input', { bubbles: true })),
    ],
  ])
    test(
      'AIチェック中に別の資料を開くと、前の資料の内容を含まない案内だけを出す：' +
        (editable ? '設計書・' : '規約・観点表・') +
        name,
      async (t) => {
        const send = Promise.withResolvers();
        const s = await proposal(t, { editable, send });
        before(s);
        s.check.reset();
        s.check.reset();
        s.editor.value = '別の資料';
        send.resolve();
        await tick();
        assert.equal(s.notice().hidden, false);
        assert.match(
          s.notice().textContent,
          /結果を表示していません.*済んでいる可能性.*もう一度送信/s,
        );
        assert.doesNotMatch(s.notice().textContent, /甲|乙/);
        assert.doesNotMatch(s.box.textContent, /不足機能/);
        assert.equal(s.editor.value, '別の資料');
        assert.equal(s.posts(), 3);
        s.button('案内を閉じる').click();
        s.check.reset();
        assert.equal(s.notice().hidden, true);
      },
    );

test('元に戻す確認に案件の再確認が重なっても、終わるのを待って元に戻す', async (t) => {
  const s = await proposal(t);
  s.apply().click();
  await tick();
  assert.equal(s.editor.value, '直した文案/乙');
  s.hold();
  s.button('直前のAI反映を元に戻す').click();
  await tick();
  s.main.hidden = true;
  await s.recheck('loading');
  await s.release(0);
  s.pass();
  await s.recheck('ready');
  assert.equal(s.editor.value, '直した文案/乙');
  s.main.hidden = false;
  await tick();
  await tick();
  assert.equal(s.editor.value, '甲/乙');
});

test('元に戻す確認中に下書きを編集したら、編集を残して次の操作を示す', async (t) => {
  const s = await proposal(t);
  s.apply().click();
  await tick();
  s.hold();
  const undo = s.button('直前のAI反映を元に戻す');
  undo.click();
  await tick();
  s.editor.value += '追記';
  s.editor.dispatchEvent(new s.doc.defaultView.Event('input', { bubbles: true }));
  await s.release(0);
  assert.equal(s.editor.value, '直した文案/乙追記');
  assert.match(s.doc.querySelector('.draft-undo').textContent, /元に戻していません.*もう一度/s);
  s.pass();
  undo.click();
  await tick();
  assert.equal(s.editor.value, '甲/乙追記');
});
