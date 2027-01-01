import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { fixture, reply } from '../helpers/ai-provider.mjs';
import { git } from '../helpers/review.mjs';
import { attachSpec } from '../helpers/chat-candidates.mjs';
import { browserTest } from '../helpers/browser-test.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { setImmediate as settle } from 'node:timers/promises';
import { mockCodex } from '../helpers/codex.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { handle as rules } from '../../app/server/ai-rules.mjs';
import { handle as aiSettings } from '../../app/server/ai-settings.mjs';
import { handle as projects } from '../../app/server/projects.mjs';
import { handle as implementation } from '../../app/server/implementation.mjs';
import { server } from '../../app/server/web.mjs';

// すべてのファイルを対象にした実装依頼を、送信前の確認まで進められるようにする。
async function openWhole({ page, $, c, name = 'Claude' }) {
  updateProjects(c, (db) => {
    const [project] = db.projects;
    delete project.impacts;
    addChecklist(project);
  });
  await page.reload();
  await $('workspace').waitFor();
  await $('ai').selectOption(name);
}
function addChecklist(project) {
  const table = {
    id: 'CHECKLIST-a',
    purpose: 'implementation',
    title: '実装観点',
    items: [{ id: 'ITEM-a', text: '範囲を確認する' }],
  };
  project.checklists = [table];
  project.records.push(table);
}

async function open(t, client) {
  const { c } = fixture(t);
  mkdirSync(join(c.root, 'src'));
  writeFileSync(join(c.root, 'src/name.js'), 'sample');
  git(c.root, 'add', 'src/name.js');
  updateProjects(c, (db) => {
    const [project] = db.projects;
    attachSpec(project);
    project.impacts['TASK-a'].direct = [{ file: 'note.txt' }];
    project.aiRules.instructions = Array.from({ length: 12 }, (_, i) => ({
      id: 'INSTRUCTION-' + i,
      taskId: 'TASK-a',
      ai: 'Claude',
      instruction: '以前の依頼 ' + i,
      ruleIds: ['RULE-a'],
      templateId: 'TEMPLATE-a',
      policy: { allowedPaths: ['note.txt'], deniedPaths: [], maxFiles: 1, maxLines: 9 },
      createdAt: '2026-12-31T00:00:00.000Z',
    }));
  });
  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-only';
  t.after(() => {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  });
  const ai = { calls: 0, answer: Promise.reject(new Error('送信しない')) };
  ai.answer.catch(() => {});
  t.mock.method(globalThis, 'fetch', async (target) => {
    assert.equal(String(target), 'https://api.anthropic.com/v1/messages');
    ai.calls++;
    return ai.answer;
  });
  let url;
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) url = new URL(line.slice(11));
  });
  const srv = client
    ? server(
        c,
        0,
        new Map([
          ['projects', projects],
          ['implementation', implementation],
          ['ai-settings', (args) => aiSettings(args, client)],
          ['ai-rules', (args) => rules(args, undefined, undefined, undefined, client)],
        ]),
      )
    : server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 600 } });
  await page.goto(url.origin + '/implementation-chat' + url.hash);
  const $ = (id) => page.locator('#' + id);
  await $('workspace').waitFor();
  await $('ai').selectOption(client ? 'Codex' : 'Claude');
  return { page, $, ai, c };
}

browserTest('両モードのチャット欄の操作と画面復帰で、再読み込みや作り直しをしない', async (t) => {
  const { page, $, ai } = await open(t);
  let navigations = 0;
  page.on('request', (request) => {
    if (request.isNavigationRequest()) navigations++;
  });
  const text = '入力中の文章です';
  const state = () =>
    page.evaluate(() => {
      const { document, scrollY } = globalThis;
      const field = document.getElementById('request');
      return {
        value: field.value,
        caret: [field.selectionStart, field.selectionEnd],
        focused: document.activeElement === field,
        task: document.getElementById('task').value,
        checked: [...document.querySelectorAll('#workspace input:checked')].map((i) => i.value),
        scroll: [scrollY, document.getElementById('history').scrollTop],
        rebuilt: globalThis.rebuilt,
      };
    });
  for (const mode of ['consult', 'implement']) {
    await $(mode).click();
    if (mode === 'consult') {
      await $('extras').locator('summary').first().click();
      await $('tracked').getByText('src/', { exact: true }).click();
      await $('tracked').locator('input[value="src/name.js"]').check();
      await $('sources').locator('input[value="SPEC-a"]').check();
      await $('materials').filter({ hasText: 'sample' }).waitFor();
    } else {
      await $('targets').locator('input').first().check();
      await $('rules').locator('input').first().check();
    }
    await $('request').fill(text);
    await page.evaluate(() => {
      const { document } = globalThis;
      const field = document.getElementById('request');
      field.focus();
      field.setSelectionRange(2, 5);
      document.getElementById('history').scrollTop = 20;
      globalThis.scrollTo(0, 60);
      globalThis.rebuilt = 0;
      globalThis.watcher?.disconnect();
      globalThis.watcher = new globalThis.MutationObserver((rows) => {
        globalThis.rebuilt += rows.length;
      });
      globalThis.watcher.observe(document.getElementById('workspace'), {
        attributes: true,
        attributeFilter: ['hidden'],
      });
      globalThis.watcher.observe(document.getElementById('history'), { childList: true });
    });
    const before = await state();
    assert.ok(before.focused && before.checked.length);
    assert.ok(before.scroll.every((y) => y > 0));
    assert.ok(await $('preview').isEnabled());
    const loaded = navigations;
    for (const kind of ['focus', 'visibilitychange', '両方']) {
      const pending = Promise.withResolvers();
      const hold = async (route) => {
        await pending.promise;
        await route.continue();
      };
      await page.route('**/api/projects', hold);
      await page.evaluate((kind) => {
        const { Event, document } = globalThis;
        if (kind !== 'visibilitychange') globalThis.dispatchEvent(new Event('focus'));
        if (kind !== 'focus') document.dispatchEvent(new Event('visibilitychange'));
      }, kind);
      try {
        await page.locator('#app-nav[data-project-state=loading]').waitFor();
        assert.ok(await $('preview').isDisabled());
        assert.deepEqual(await state(), before, mode + kind);
      } finally {
        pending.resolve();
      }
      await page.locator('#preview:enabled').waitFor();
      await page.unroute('**/api/projects', hold);
      assert.deepEqual(await state(), before, mode + kind);
    }
    // 変換中を含む Enter とクリックは、送信・遷移・再描画を起こさない。
    await page.evaluate(() => {
      const field = globalThis.document.getElementById('request');
      field.dispatchEvent(
        new globalThis.KeyboardEvent('keydown', {
          key: 'Enter',
          keyCode: 229,
          isComposing: true,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await $('request').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('続き');
    const after = await state();
    assert.equal(after.value, text + '\n続き');
    assert.equal(after.rebuilt, 0);
    assert.equal(navigations, loaded);
    assert.ok(await $('confirmation').isHidden());
  }
  assert.equal(ai.calls, 0);
});

// 指定した GET を止め、届いたことを確認してから順番に進める。
async function gate(page, path) {
  const reached = Promise.withResolvers();
  const released = Promise.withResolvers();
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      reached.resolve();
      await released.promise;
      await route.continue();
    },
  );
  return { reached: reached.promise, release: released.resolve };
}

for (const scene of ['相談の資料選択後', '相談の回答受信後', '実装依頼の確認前'])
  browserTest('照合の通信中に復帰しても入力・選択・回答を失わない　' + scene, async (t) => {
    const { page, $, ai } = await open(t);
    const answer = Promise.withResolvers();
    ai.answer = answer.promise;
    if (scene === '実装依頼の確認前') {
      await $('implement').click();
      await $('targets').locator('input').first().check();
      await $('rules').locator('input').first().check();
    }
    await $('request').fill('入力した本文');
    await page.locator('#preview:enabled').waitFor();
    const spec = $('sources').locator('input[value="SPEC-a"]');
    if (scene === '相談の資料選択後') await $('extras').locator('summary').first().click();
    if (scene === '相談の回答受信後') {
      const dispatched = page.waitForRequest(
        (request) => request.postDataJSON()?.action === 'send',
      );
      await $('preview').click();
      await dispatched;
    }
    const verification = await gate(page, '/api/implementation');
    if (scene === '相談の資料選択後') await spec.check();
    if (scene === '相談の回答受信後') answer.resolve(reply({ answer: '模擬の回答' }));
    if (scene === '実装依頼の確認前') await $('preview').click();
    await verification.reached;
    const projects = await gate(page, '/api/projects');
    await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
    await projects.reached;
    assert.equal(await page.locator('#app-nav').getAttribute('data-project-state'), 'loading');
    const verified = page.waitForResponse((r) => r.url().endsWith('/api/implementation'));
    verification.release();
    await (await verified).finished();
    // 応答を受けた画面側の処理が終わるまで待つ。
    await page.evaluate(
      () => new Promise((done) => globalThis.setTimeout(() => globalThis.setTimeout(done))),
    );
    assert.ok(await $('workspace').isVisible());
    assert.equal(await $('request').inputValue(), '入力した本文');
    projects.release();
    await page.locator('#app-nav[data-project-state=ready]').waitFor();
    if (scene === '相談の資料選択後') {
      await $('materials').filter({ hasText: '見出しを短くする' }).waitFor();
      await page.locator('#preview:enabled').waitFor();
      assert.ok(await spec.isChecked());
    }
    if (scene === '相談の回答受信後') {
      await $('history').getByText('模擬の回答').waitFor();
      assert.equal(ai.calls, 1);
    }
    if (scene === '実装依頼の確認前') {
      await page.locator('#draft:enabled').waitFor();
      assert.ok(await $('targets').locator('input').first().isChecked());
      assert.equal(ai.calls, 0);
    }
    assert.ok(await $('workspace').isVisible());
    assert.equal(await $('request').inputValue(), '入力した本文');
  });

for (const mode of ['consult', 'implement'])
  browserTest('送信を押した後に内容が変わって復帰したら、見ていない内容で進めない　' + mode, async (t) => {
    const { page, $, ai, c } = await open(t);
    ai.answer = Promise.resolve(reply({ answer: '模擬の回答' }));
    await $(mode).click();
    await $('request').fill('入力した本文');
    if (mode === 'consult') {
      await $('extras').locator('summary').first().click();
      await $('sources').locator('input[value="SPEC-a"]').check();
      await $('materials').filter({ hasText: '見出しを短くする' }).waitFor();
    } else {
      await $('targets').locator('input').first().check();
      await $('rules').locator('input').first().check();
    }
    await page.locator('#preview:enabled').waitFor();
    const verification = await gate(page, '/api/implementation');
    await $('preview').click();
    await verification.reached;
    // 別の画面での編集に当たる変更。相談は本文だけ、実装依頼は規約を変える。
    updateProjects(c, (db) => {
      const [project] = db.projects;
      if (mode === 'consult') {
        for (const row of [...project.documents, ...project.records])
          if (row.id === 'SPEC-a') row.content = '見出しを長くする';
      } else
        for (const row of [...project.aiRules.rules, ...project.records])
          if (row.id === 'RULE-a') Object.assign(row, { title: '改訂した規約', text: '長くする' });
    });
    await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
    await page.locator('#app-nav[data-project-state=ready]').waitFor();
    verification.release();
    await $('status').filter({ hasText: '未送信です' }).waitFor();
    await page.locator('#preview:enabled').waitFor();
    assert.equal(ai.calls, 0);
    assert.ok(await $('confirmation').isHidden());
    assert.equal(await $('request').inputValue(), '入力した本文');
    if (mode === 'implement') {
      assert.match(await $('rules').innerText(), /改訂した規約/);
      assert.ok(await $('rules').locator('input').first().isChecked());
      assert.ok(await $('targets').locator('input').first().isChecked());
      return;
    }
    assert.ok(await $('sources').locator('input[value="SPEC-a"]').isChecked());
    assert.match(await $('materials').textContent(), /見出しを長くする/);
    await $('preview').click();
    await $('history').getByText('模擬の回答').waitFor();
    assert.equal(ai.calls, 1);
  });

browserTest('資料を添付した実装依頼は、自分の影響分析の記録後に復帰しても確認へ進み、資料の変更では止まる', async (t) => {
  const { page, $, ai, c } = await open(t);
  await openWhole({ page, $, c });
  await $('implement').click();
  await $('request').fill('入力した本文');
  await $('rules').locator('input').first().check();
  await $('extras').locator('summary').first().click();
  const spec = $('sources').locator('input[value="SPEC-a"]');
  await spec.check();
  await $('allow-new').check();
  await $('materials').filter({ hasText: '見出しを短くする' }).waitFor();
  await page.locator('#preview:enabled').waitFor();
  const focus = async () => {
    const checked = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/ai-settings' && r.ok(),
    );
    await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
    await checked;
  };
  // 送信内容の作成を止め、その間に画面へ復帰する。
  const target = (url) => url.search === '?chat';
  const prepare = async (during) => {
    const released = Promise.withResolvers();
    const providerPreview = (request) => request.postDataJSON()?.action === 'providerPreview';
    const hold = async (route) => {
      if (!providerPreview(route.request())) return route.fallback();
      await released.promise;
      await route.continue();
    };
    await page.route(target, hold);
    const reached = page.waitForRequest(providerPreview);
    await $('preview').click();
    await reached;
    during?.();
    await focus();
    released.resolve();
    return () => page.unroute(target, hold);
  };
  let done = await prepare();
  await page.locator('#confirmation:visible').waitFor();
  await done();
  assert.match(await $('coverage').innerText(), /新規ファイルの追加\s許可/);
  assert.match(await $('impact').textContent(), /すべてのファイル/);

  done = await prepare(() =>
    updateProjects(c, (db) => {
      const [project] = db.projects;
      for (const row of [...project.documents, ...project.records])
        if (row.id === 'SPEC-a') row.content = '見出しを長くする';
    }),
  );
  await $('status').filter({ hasText: '未送信です' }).waitFor();
  await done();
  await page.locator('#preview:enabled').waitFor();
  assert.ok(await $('confirmation').isHidden());
  assert.match(await $('materials').textContent(), /見出しを長くする/);
  assert.ok(await spec.isChecked());
  assert.ok(await $('allow-new').isChecked());
  assert.equal(await $('request').inputValue(), '入力した本文');
  await $('preview').click();
  await page.locator('#confirmation:visible').waitFor();
  assert.match(await $('payload').textContent(), /見出しを長くする/);
  assert.equal(ai.calls, 0);
});

for (const mode of ['consult', 'implement'])
  browserTest('機密の確認は同じ内容の復帰で残り、変更が見つかったら同意を取り消す　' + mode, async (t) => {
    const { page, $, ai, c } = await open(t);
    ai.answer = Promise.resolve(reply({ answer: '模擬の回答' }));
    if (mode === 'implement') await openWhole({ page, $, c });
    await $(mode).click();
    await $('request').fill('見出しを直す\npassword foobarbaz');
    await $('extras').locator('summary').first().click();
    const spec = $('sources').locator('input[value="SPEC-a"]');
    await spec.check();
    await $('materials').filter({ hasText: '見出しを短くする' }).waitFor();
    if (mode === 'implement') await $('rules').locator('input').first().check();
    const box = $('doubts').getByRole('checkbox');
    const submit =
      mode === 'consult'
        ? $('doubts').getByRole('button', { name: '機密ではないことを確認して送信' })
        : $('send');
    const prepare = async () => {
      await page.locator('#preview:enabled').waitFor();
      await $('preview').click();
      await page.locator('#doubts:visible').waitFor();
      await page.locator('#draft:enabled').waitFor();
      if (mode === 'implement') {
        assert.ok(await submit.isDisabled());
        await box.check();
      }
    };
    const resume = async () => {
      await page.evaluate(() => {
        globalThis.dispatchEvent(new globalThis.Event('focus'));
        globalThis.document.dispatchEvent(new globalThis.Event('visibilitychange'));
      });
      await page.locator('#app-nav[data-project-state=ready]').waitFor();
      await page.locator('#preview:enabled').waitFor();
    };
    await prepare();
    await resume();
    assert.ok(await $('doubts').isVisible());
    if (mode === 'implement') assert.ok(await box.isChecked());

    updateProjects(c, (db) => {
      const [project] = db.projects;
      for (const row of [...project.documents, ...project.records])
        if (row.id === 'SPEC-a') row.content = '見出しを長くする';
    });
    await resume();
    await $('status').filter({ hasText: '未送信です' }).waitFor();
    assert.ok(await $('doubts').isHidden());
    assert.ok(await $('confirmation').isHidden());
    assert.ok(await spec.isChecked());
    assert.match(await $('materials').textContent(), /見出しを長くする/);
    assert.equal(ai.calls, 0);

    await prepare();
    await resume();
    assert.equal(ai.calls, 0);
    const sent = page.waitForRequest((request) => request.postDataJSON()?.action === 'send');
    await submit.click();
    assert.equal((await sent).postDataJSON().acknowledged, true);
    await page.locator('#draft:enabled').waitFor();
    assert.equal(ai.calls, 1);
  });

for (const mode of ['consult', 'implement'])
  browserTest('機密の確認後に Codex へログインし直したら同意を取り消し、変わらなければ残す　' + mode, async (t) => {
    const options = { raw: '模擬の回答' };
    const { client, calls } = mockCodex(options);
    const login = async () => {
      await client.settings('login');
      await settle();
      assert.equal((await client.settings()).state, 'ready');
    };
    await login();
    const { page, $, c } = await open(t, client);
    if (mode === 'implement') await openWhole({ page, $, c, name: 'Codex' });
    await $(mode).click();
    await $('request').fill('見出しを直す\npassword foobarbaz');
    if (mode === 'implement') await $('rules').locator('input').first().check();
    const sent = () => calls.filter((call) => call.method === 'turn/start').length;
    const prepare = async () => {
      await page.locator('#preview:enabled').waitFor();
      await $('preview').click();
      await page.locator('#doubts:visible').waitFor();
      await page.locator('#draft:enabled').waitFor();
      if (mode === 'implement') await $('doubts').getByRole('checkbox').check();
    };
    const submit = () =>
      (mode === 'consult' ? $('doubts').getByRole('button') : $('send')).click();
    const resume = async () => {
      const checked = page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/ai-settings' && r.ok(),
      );
      await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
      await checked;
      await page.locator('#preview:enabled').waitFor();
    };
    for (const email of ['private@example.invalid', 'other@example.invalid']) {
      await prepare();
      await resume();
      assert.ok(await $('doubts').isVisible());
      // 別のタブでのログアウトと再ログイン。2回目は別のアカウント。
      await client.settings('logout');
      options.email = email;
      await login();
      await resume();
      await $('status').filter({ hasText: '未送信です' }).waitFor();
      assert.ok(await $('doubts').isHidden());
      assert.ok(await $('confirmation').isHidden());
      assert.equal(sent(), 0);
    }
    // 画面が気付く前に押しても、サーバーが拒否する。
    await prepare();
    await client.settings('logout');
    await login();
    const refused = page.waitForResponse((r) => r.status() === 409);
    await submit();
    await refused;
    await page.locator('#draft:enabled').waitFor();
    assert.ok(await $('doubts').isHidden());
    assert.equal(sent(), 0);

    await resume();
    await prepare();
    await resume();
    const response = page.waitForResponse((r) => r.request().postDataJSON()?.action === 'send');
    await submit();
    assert.equal((await response).status(), 200);
    assert.equal(sent(), 1);
  });
