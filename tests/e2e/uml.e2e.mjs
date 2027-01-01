import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { setup } from '../helpers/review.mjs';
import { reply } from '../helpers/ai-provider.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { server } from '../../app/server/web.mjs';
import { kinds } from '../../app/services/design/uml.mjs';
import { settings } from '../../app/services/review/tools.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

async function workspace(t) {
  const { repo, aux } = setup(t);
  const second = setup(t);
  const c = { root: repo, dir: aux };
  const spec = { type: 'SPEC', id: 'SPEC-a', title: '注文の仕様', content: '会員は注文できる。', specIds: ['SPEC-a'], sourceIds: [] };
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects = [
      { id: 'PROJECT-a', name: '合成A', directory: repo, records: [{ id: spec.id, title: spec.title, specIds: [spec.id] }], links: [], documents: [spec] },
      { id: 'PROJECT-b', name: '合成B', directory: second.repo, records: [], links: [] },
    ].map((row) => ({ ...row, defaults: {} }));
  });
  const original = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-uml-key';
  t.after(() => {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  });
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.slice('Dashboard: '.length));
  });
  const calls = [];
  const provider = { answer: () => reply({ status: 'ok', mermaid: 'flowchart TD\n  A(作成) --> B(完了)', missing: [] }) };
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls.push(JSON.parse(options.body));
    return provider.answer();
  });
  const srv = server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const problems = [];
  async function open(key) {
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', () => problems.push('例外'));
    page.on('console', (msg) => {
      if (/Content Security Policy/.test(msg.text())) problems.push('CSP');
    });
    page.on('request', (req) => {
      if (new URL(req.url()).origin !== base.origin) problems.push('外部通信');
    });
    await page.goto(base.origin + '/uml' + (key ? '?view=' + key : '') + base.hash);
    await page.locator('#uml-tabs').waitFor();
    return page;
  }
  const saved = (i = 0) => readProjects(c).projects[i].umlDiagrams ?? [];
  return { c, open, saved, calls, provider, problems, context, base };
}
const panel = (page, key) => page.locator('#uml-panel-' + key);
const entry = (page, key) => panel(page, key).locator('.uml-entry:visible');
const body = (page, key) => entry(page, key).locator('textarea');
const drawn = (page, key) => entry(page, key).locator('.diagram svg text').first();
const save = async (page, key) => {
  await entry(page, key).getByRole('button', { name: '保存', exact: true }).click();
  await entry(page, key).getByText(/^保存しました/).waitFor();
};

test('UMLの8種のひな形を表示・保存し、再読込と戻る操作で同じタブに戻る', async (t) => {
  const { open, saved, problems, base } = await workspace(t);
  const page = await open();
  assert.equal(await page.getByRole('tab').count(), 8);
  // 同じ切替を、共通ナビのリンクとして二重に出さない。
  await page.locator('#app-nav[data-project-state=ready]').waitFor();
  assert.equal(await page.locator('main a[data-screen=state], main .screen-links a[href*="view=state"]').count(), 1);
  assert.equal(await page.getByRole('navigation', { name: '作業の切り替え' }).count(), 0);
  assert.equal(await page.getByRole('tab', { name: /未登録/ }).count(), 8);
  await page.locator('#app-nav .rail a[href^="/uml"][aria-current=page]').getByText('UML', { exact: true }).waitFor();
  for (const { key, template, note } of kinds) {
    await page.locator('#uml-tab-' + key).click();
    assert.equal(new URL(page.url()).searchParams.get('view'), key);
    if (note) await panel(page, key).getByText(/正式な UML 記法ではありません/).waitFor();
    await panel(page, key).getByRole('button', { name: 'ひな形を入力欄に入れる' }).click();
    await drawn(page, key).waitFor();
    assert.equal(await body(page, key).inputValue(), template);
    await page.locator('#uml-tab-' + key).getByText('未登録・未保存').waitFor();
  }
  await page.goBack();
  await panel(page, 'component').waitFor();
  assert.equal(await body(page, 'component').inputValue(), kinds[6].template);
  await save(page, 'component');
  await page.reload();
  await drawn(page, 'component').waitFor();
  assert.equal(new URL(page.url()).hash, base.hash);
  await page.locator('#uml-tab-component').getByText('登録済み 1件').waitFor();
  assert.deepEqual(saved().map((row) => row.kind), ['component']);
  page.once('dialog', (dialog) => dialog.accept());
  await entry(page, 'component').getByRole('button', { name: '図を削除' }).click();
  await page.locator('#uml-tab-component').getByText('未登録').waitFor();
  assert.deepEqual(saved(), []);
  assert.deepEqual(problems, []);
});

test('空の保存と移動を妨げず、キーボード・狭い画面・明暗・読み上げで使える', async (t) => {
  const { open, saved, problems } = await workspace(t);
  const page = await open('usecase');
  await save(page, 'usecase');
  await entry(page, 'usecase').getByText(/「未登録」のまま/).waitFor();
  assert.equal(saved()[0].content, '');
  await page.locator('#uml-tab-usecase').focus();
  const order = ['ArrowRight', 'End', 'ArrowRight', 'ArrowLeft', 'Home'];
  const expected = ['class', 'deployment', 'usecase', 'deployment', 'usecase'];
  for (const [i, key] of order.entries()) {
    await page.keyboard.press(key);
    await panel(page, expected[i]).waitFor();
    assert.equal(await page.evaluate(() => globalThis.document.activeElement.id), 'uml-tab-' + expected[i]);
  }
  await panel(page, 'usecase').getByRole('button', { name: 'ひな形を入力欄に入れる' }).click();
  await drawn(page, 'usecase').waitFor();
  const picture = page.getByRole('img', { name: /ユースケース図のプレビュー.*利用者.*注文する/ });
  await picture.waitFor();
  await panel(page, 'usecase').getByText('図の中の文字を読む').click();
  await panel(page, 'usecase').getByRole('listitem').filter({ hasText: '支払う' }).waitFor();
  for (const colorScheme of ['light', 'dark'])
    for (const width of [320, 1280]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 800 });
      const layout = await page.evaluate(() => {
        const doc = globalThis.document;
        const shown = [...doc.querySelectorAll('#uml-tabs [role=tab]')].every((tab) => {
          const { left, right } = tab.getBoundingClientRect();
          return left >= 0 && right <= globalThis.innerWidth;
        });
        const host = doc.querySelector('.uml-entry:not([hidden]) .diagram [role=img]');
        const label = host.shadowRoot.querySelector('text');
        return {
          fits: doc.documentElement.scrollWidth <= globalThis.innerWidth && shown,
          color: globalThis.getComputedStyle(label).fill,
          size: label.getBoundingClientRect().height,
        };
      });
      assert.equal(layout.fits, true);
      // 背景は常に暗いので、OS の明暗にかかわらず明るい文字で描く。
      const [red] = layout.color.match(/[\d.]+/g).map(Number);
      assert.ok(layout.color.startsWith('color') ? red > 0.6 : red > 150);
      assert.ok(layout.size > 8);
    }
  // CSP を変えないため、検査用のスクリプトは開発者用の経路で評価する。
  await page.evaluate(axe);
  const violations = await page.evaluate(async () =>
    (await globalThis.axe.run('main')).violations.map((v) => v.id),
  );
  assert.deepEqual(violations, []);
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.locator('#app-footer a[href^="/tasks"]').click();
  assert.equal(new URL(page.url()).pathname, '/uml');
  await save(page, 'usecase');
  await page.locator('#app-footer a[href^="/tasks"]').click();
  await page.waitForURL(/\/tasks/);
  assert.deepEqual(problems, []);
});

test('構文エラー・設定指定・悪意のある図・大きい図で画面が壊れず、外部へ通信しない', async (t) => {
  const { open, problems } = await workspace(t);
  const page = await open('activity');
  const status = entry(page, 'activity').locator('.diagram-status');
  const write = async (text, expected) => {
    await body(page, 'activity').fill(text);
    await status.filter({ hasText: expected }).waitFor();
  };
  await write('flowchart LR\n  A -->', /2行目.*構文エラー/);
  assert.equal(await entry(page, 'activity').locator('.diagram-frame').isVisible(), false);
  await write('%%{init: {"themeCSS":"*{display:none}"}}%%\nflowchart LR\nA-->B', /設定.*使えません/);
  await write('gantt\ntitle x', /対応していない図/);
  await write('classDiagram\nclass A', /種類が違います/);
  await write(
    'flowchart LR\nA["<img src=x onerror=window.hacked=1><script>window.hacked=1</script>"]-->B\n' +
      'click A "https://example.invalid"\nclick B call alert()\nB@{ img: "https://example.invalid/a.png" }\n' +
      'style A fill:red',
    /リンク・クリック操作・外部画像は表示しません/,
  );
  const unsafe = await entry(page, 'activity').evaluate((form) => {
    const tree = form.querySelector('[role=img]').shadowRoot;
    return [globalThis.hacked, tree.querySelectorAll('script,a,image,style,foreignObject,[onclick],[onerror],[href]').length];
  });
  assert.deepEqual(unsafe, [undefined, 0]);
  const lines = Array.from({ length: 490 }, (_, i) => 'N' + (i % 190) + '-->N' + ((i * 7 + 3) % 190));
  await body(page, 'activity').fill('flowchart TD\n' + lines.join('\n'));
  // 描画中でも画面の操作に応答する。
  await page.locator('#uml-tab-state').click();
  await panel(page, 'state').waitFor();
  await page.locator('#uml-tab-activity').click();
  await status.filter({ hasText: /表示しています|大きすぎ|時間内/ }).waitFor();
  await write('flowchart LR\n' + Array.from({ length: 501 }, (_, i) => 'A-->B' + i).join('\n'), /大きすぎ/);
  assert.deepEqual(problems, []);
});

test('描画が終わらないときは打ち切り、画面は操作でき、次の図を表示する', async (t) => {
  const { open, context } = await workspace(t);
  let endless = true;
  await context.route('**/uml-worker.js', (route) =>
    endless
      ? route.fulfill({ contentType: 'text/javascript', body: 'onmessage = () => { for (;;); };' })
      : route.continue(),
  );
  const page = await open('class');
  await panel(page, 'class').getByRole('button', { name: 'ひな形を入力欄に入れる' }).click();
  await page.locator('#uml-tab-state').click();
  await panel(page, 'state').waitFor();
  await page.locator('#uml-tab-class').click();
  await entry(page, 'class').getByText(/時間内に終わらなかった/).waitFor({ timeout: 20000 });
  endless = false;
  await body(page, 'class').fill('classDiagram\n  class A["会員"]');
  await drawn(page, 'class').waitFor();
});

test('自動生成は確認・採用まで保存せず、タブを移っても別の種類に混ざらない', async (t) => {
  const { open, saved, calls, provider, problems } = await workspace(t);
  const page = await open('activity');
  const held = Promise.withResolvers();
  const normal = provider.answer;
  provider.answer = async () => {
    await held.promise;
    return normal();
  };
  const section = panel(page, 'activity');
  await section.getByRole('button', { name: '自動生成' }).click();
  await section.getByRole('button', { name: '承認して送信' }).waitFor();
  assert.match(await section.locator('.uml-output pre').innerText(), /会員は注文できる/);
  assert.equal(calls.length, 0);
  await section.getByRole('button', { name: '承認して送信' }).click();
  await page.locator('#uml-tab-activity').getByText(/作成中/).waitFor();
  await page.locator('#uml-tab-class').click();
  await body(page, 'class').fill('classDiagram\n  class B');
  held.resolve();
  await page.locator('#uml-tab-activity').getByText(/確認待ち/).waitFor();
  assert.equal(await panel(page, 'class').locator('.uml-output').isVisible(), false);
  assert.equal(await body(page, 'class').inputValue(), 'classDiagram\n  class B');
  await page.locator('#uml-tab-activity').click();
  await section.locator('.uml-output .diagram svg text').first().waitFor();
  assert.equal(await body(page, 'activity').inputValue(), '');
  assert.deepEqual(saved(), []);
  await body(page, 'activity').fill('flowchart LR\n  既存 --> 入力');
  await section.getByRole('button', { name: '採用して入力欄に入れる' }).click();
  assert.match(await body(page, 'activity').inputValue(), /作成/);
  await section.locator('.uml-list button').first().click();
  assert.match(await body(page, 'activity').inputValue(), /既存/);
  assert.deepEqual(saved(), []);
  assert.equal(calls.length, 1);
  provider.answer = () => reply({ status: 'ok', mermaid: 'flowchart TD\n  A -->', missing: [] });
  await section.getByRole('button', { name: '自動生成' }).click();
  await section.getByRole('button', { name: '承認して送信' }).click();
  await section.getByRole('button', { name: 'エラーのまま入力欄に入れて直す' }).waitFor();
  await section.locator('.uml-output').getByText(/構文エラー/).waitFor();
  await section.getByRole('button', { name: '採用しない' }).click();
  assert.match(await body(page, 'activity').inputValue(), /既存/);
  assert.deepEqual(problems, []);
});

// 同じ位置を2回押す。dblclick と違い、1回目の処理で位置が変わっても2回目の座標は変えない。
async function pressTwice(page, button, gap) {
  await button.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await button.boundingBox();
  const spot = [x + width / 2, y + height / 2];
  await page.mouse.click(...spot);
  await page.waitForTimeout(gap);
  await page.mouse.click(...spot);
}

test('承認して送信を二重に押しても画面を移らず、1回だけ送って結果を受け取る', async (t) => {
  const { open, calls, provider, problems } = await workspace(t);
  const normal = provider.answer;
  const cases = [
    ...[0, 80, 150, 250, 400].map((gap) => ({ gap, width: 1280, height: 900 })),
    ...[700, 1080].map((height) => ({ gap: 150, width: 1280, height })),
    ...[[1280, 900], [1280, 700], [390, 800]].map(([width, height]) => ({ width, height })),
  ];
  for (const { gap, width, height } of cases) {
    const held = Promise.withResolvers();
    provider.answer = async () => {
      await held.promise;
      return normal();
    };
    const page = await open('activity');
    await page.setViewportSize({ width, height });
    const dialogs = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      dialog.accept();
    });
    const section = panel(page, 'activity');
    await section.getByRole('button', { name: '自動生成' }).click();
    const send = section.getByRole('button', { name: '承認して送信' });
    await send.waitFor();
    const before = calls.length;
    if (gap === undefined) await send.dblclick();
    else await pressTwice(page, send, gap);
    await page.waitForTimeout(300);
    const label = JSON.stringify({ gap, width, height });
    assert.equal(new URL(page.url()).pathname, '/uml', label);
    // 送信中も確認欄を残し、押した位置に別の操作を置かない。
    assert.equal(await send.isDisabled(), true, label);
    held.resolve();
    await section.getByRole('button', { name: '採用して入力欄に入れる' }).waitFor();
    assert.equal(calls.length - before, 1, label);
    assert.deepEqual(dialogs, [], label);
    await page.close();
  }
  assert.deepEqual(problems, []);
});

test('作成中と確認待ちの結果は、ページや案件を移る前に1回だけ確認する', async (t) => {
  const { open, provider } = await workspace(t);
  const normal = provider.answer;
  const held = Promise.withResolvers();
  provider.answer = async () => {
    await held.promise;
    return normal();
  };
  const page = await open('activity');
  const section = panel(page, 'activity');
  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    dialog.dismiss();
  });
  const leave = async (expected) => {
    await page.locator('#app-footer a[href^="/tasks"]').click();
    assert.equal(new URL(page.url()).pathname, '/uml');
    assert.equal(dialogs.length, expected ? 1 : 0);
    if (expected) assert.match(dialogs.pop(), expected);
  };
  await section.getByRole('button', { name: '自動生成' }).click();
  await section.getByRole('button', { name: '承認して送信' }).click();
  await leave(/^AI が作成中の結果や確認待ちの結果は失われます/);
  await page.locator('#uml-tab-class').click();
  await page.locator('#uml-tab-activity').click();
  assert.deepEqual(dialogs, []);
  held.resolve();
  await section.getByRole('button', { name: '採用しない' }).waitFor();
  // 入力がなく結果だけがあるときも、案件を切り替える前に確認する。
  const projects = page.locator('#app-nav select').first();
  await projects.selectOption('PROJECT-b');
  assert.equal(dialogs.length, 1);
  assert.match(dialogs.pop(), /^AI が作成中の結果や確認待ちの結果は失われます/);
  assert.equal(await projects.inputValue(), 'PROJECT-a');
  await page.locator('#uml-tab-class').click();
  await body(page, 'class').fill('classDiagram\n  class B');
  await leave(/^未保存の入力と、AI が作成中/);
  await projects.selectOption('PROJECT-b');
  assert.match(dialogs.pop(), /^未保存の入力と、AI が作成中/);
  await body(page, 'class').fill('');
  await page.locator('#uml-tab-activity').click();
  await section.getByRole('button', { name: '採用しない' }).click();
  // 材料が足りないという案内だけなら、失う結果がないため確認しない。
  provider.answer = () => reply({ status: 'insufficient', mermaid: '', missing: ['登場人物'] });
  await section.getByRole('button', { name: '自動生成' }).click();
  await section.getByRole('button', { name: '承認して送信' }).click();
  await section.getByRole('heading', { name: '図を作りませんでした' }).waitFor();
  await page.locator('#app-footer a[href^="/tasks"]').click();
  await page.waitForURL(/\/tasks/);
  assert.deepEqual(dialogs, []);
});

test('画面の処理が遅れても二重押しの保護が切れず、入力の直後の押下は捨てない', async (t) => {
  const { open, provider } = await workspace(t);
  const normal = provider.answer;
  for (const fail of [true, false]) {
    const held = Promise.withResolvers();
    provider.answer = async () => {
      await held.promise;
      return fail ? new Response('', { status: 529 }) : normal();
    };
    const page = await open('activity');
    const dialogs = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      dialog.dismiss();
    });
    const section = panel(page, 'activity');
    await section.getByRole('button', { name: '自動生成' }).click();
    const send = section.getByRole('button', { name: '承認して送信' });
    await send.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await send.boundingBox();
    const spot = [x + width / 2, y + height / 2];
    await page.mouse.click(...spot);
    await page.waitForTimeout(700);
    // 結果を表示した直後に画面の処理を900ms止め、その間に押す。
    const blocked = page.waitForEvent('console', (msg) => msg.text() === '停止');
    await section.evaluate((node) => {
      const view = node.ownerDocument.defaultView;
      const output = node.querySelector('.uml-output');
      new view.MutationObserver((_, observer) => {
        if (!output.hidden && !/作成結果/.test(output.textContent)) return;
        observer.disconnect();
        view.console.log('停止');
        const until = view.performance.now() + 900;
        while (view.performance.now() < until);
      }).observe(output, { childList: true, attributes: true });
    });
    held.resolve();
    await blocked;
    // 変更からは0.6秒を過ぎ、まだ描画されていない時点。
    await page.waitForTimeout(700);
    await page.mouse.click(...spot);
    await page.waitForTimeout(700);
    assert.equal(new URL(page.url()).pathname, '/uml');
    assert.deepEqual(dialogs, []);
    await page.close();
  }
  const page = await open('class');
  const list = panel(page, 'class').locator('.uml-list button');
  await body(page, 'class').fill('classDiagram\n  class A');
  await list.last().click();
  await page.waitForTimeout(700);
  // ポインターを「図 1」に置いたまま、図 2 に入力してすぐ押す。
  await list.first().hover();
  await page.keyboard.type('題');
  await page.mouse.down();
  await page.mouse.up();
  assert.equal(await list.first().getAttribute('aria-pressed'), 'true');
  assert.match(await body(page, 'class').inputValue(), /class A/);
});

test('結果の表示・取消・採用・保存・削除の直後に同じ位置を押しても、別の操作をしない', async (t) => {
  const { open, saved, calls, provider, problems } = await workspace(t);
  const normal = provider.answer;
  const page = await open('activity');
  const section = panel(page, 'activity');
  const name = (text) => section.getByRole('button', { name: text, exact: true });
  let asked = 0;
  page.on('dialog', (dialog) => {
    asked++;
    dialog.accept();
  });
  const stays = async (label) => {
    await page.waitForTimeout(700);
    assert.equal(new URL(page.url()).pathname, '/uml', label);
  };
  for (const gap of [0, 150, 400]) {
    await name('自動生成').click();
    await name('取り消す').waitFor();
    await pressTwice(page, name('取り消す'), gap);
    await stays('取り消す ' + gap);
    await section.getByText('取り消しました。送信していません。').waitFor();
    // 結果が出て欄が変わった瞬間の押下も、採用や移動にしない。
    for (const fail of [false, true]) {
      const held = Promise.withResolvers();
      provider.answer = async () => {
        await held.promise;
        return fail ? new Response('', { status: 529 }) : normal();
      };
      await name('自動生成').click();
      await name('承認して送信').click();
      await name('承認して送信').scrollIntoViewIfNeeded();
      const { x, y, width, height } = await name('承認して送信').boundingBox();
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.waitForTimeout(700);
      const shown = fail ? section.getByText(/混雑/) : name('採用しない');
      held.resolve();
      await shown.waitFor();
      await page.mouse.click(x + width / 2, y + height / 2);
      await stays('結果の表示 ' + fail);
      await shown.waitFor();
      if (fail) break;
      await pressTwice(page, name('採用しない'), gap);
      await stays('採用しない ' + gap);
      assert.equal(await name('取り消す').count(), 0);
    }
    provider.answer = normal;
    await name('自動生成').click();
    await name('承認して送信').click();
    await name('採用して入力欄に入れる').waitFor();
    await pressTwice(page, name('採用して入力欄に入れる'), gap);
    await stays('採用 ' + gap);
    assert.equal(await name('承認して送信').count(), 0);
    assert.match(await body(page, 'activity').inputValue(), /作成/);
    await pressTwice(page, name('保存'), gap);
    await stays('保存 ' + gap);
    assert.equal(saved().length, 1);
    await name('＋ 図を追加').click();
    await body(page, 'activity').fill('flowchart LR\n  残す --> 図');
    await save(page, 'activity');
    await section.locator('.uml-list button').first().click();
    asked = 0;
    await pressTwice(page, name('図を削除'), gap);
    await stays('図を削除 ' + gap);
    assert.equal(asked, 1);
    assert.match(saved()[0].content, /残す/);
    assert.equal(saved().length, 1);
    await name('図を削除').click();
    await section.getByText('図を削除しました。').waitFor();
  }
  assert.equal(calls.length, 9);
  assert.deepEqual(problems, []);
});

test('Toolのオン・オフに従い、材料がないときは送信しない', async (t) => {
  const { c, open, calls } = await workspace(t);
  const disable = (...disabled) => updateProjects(c, (db) => settings(db, { ...settings(db), disabled }));
  disable('search_spec');
  const page = await open('class');
  const section = panel(page, 'class');
  await section.getByText(/材料にする資料/).click();
  await section.getByText(/search_spec がオフ/).waitFor();
  await section.getByRole('button', { name: '自動生成' }).click();
  await section.getByText(/図の材料がありません/).waitFor();
  disable('generate_uml');
  await page.reload();
  await section.getByText(/generate_uml がオフのため/).waitFor();
  assert.equal(await section.getByRole('button', { name: '自動生成' }).count(), 0);
  await body(page, 'class').fill('classDiagram\n  class A');
  await save(page, 'class');
  await section.locator('.uml-off a').click();
  await page.locator('#tool-sources input[value=generate_uml]').waitFor();
  assert.equal(await page.locator('#tool-sources input[value=generate_uml]').isChecked(), false);
  await page.getByLabel('generate_uml の処理内容').click();
  await page.getByText(/UMLの自動生成だけを停止/).waitFor();
  assert.equal(calls.length, 0);
});

test('2つの画面の編集と案件の切り替えで、内容を失わず別案件へ保存しない', async (t) => {
  const { c, open, saved } = await workspace(t);
  const first = await open('class');
  await body(first, 'class').fill('classDiagram\n  class A');
  await save(first, 'class');
  const other = await open('class');
  await body(other, 'class').fill('classDiagram\n  class Other');
  await save(other, 'class');
  await body(first, 'class').fill('classDiagram\n  class Mine');
  await entry(first, 'class').getByRole('button', { name: '保存', exact: true }).click();
  const conflict = entry(first, 'class').locator('.uml-conflict');
  await conflict.getByText(/class Other/).waitFor();
  assert.match(saved()[0].content, /Other/);
  assert.match(await body(first, 'class').inputValue(), /Mine/);
  // 選択肢が「保存」の位置に現れた直後の押下は、二重押しとみなして無視する。
  await first.waitForTimeout(700);
  await conflict.getByRole('button', { name: 'この入力で上書き保存' }).click();
  await entry(first, 'class').getByText(/^保存しました/).waitFor();
  assert.match(saved()[0].content, /Mine/);
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-b';
  });
  await body(other, 'class').fill('classDiagram\n  class Wrong');
  await entry(other, 'class').getByRole('button', { name: '保存', exact: true }).click();
  await other.getByText(/プロジェクトが変わりました/).first().waitFor();
  assert.deepEqual([saved(0).length, saved(1)], [1, []]);
  assert.doesNotMatch(saved()[0].content, /Wrong/);
  await other.reload();
  await other.locator('#uml-tab-class').getByText('未登録').waitFor();
  assert.equal(await body(other, 'class').inputValue(), '');
});

test('描画の部品はUML画面だけで読み込む', async (t) => {
  const { open, base } = await workspace(t);
  assert.ok(existsSync(new URL('../../front/assets/uml-worker.js', import.meta.url)));
  const page = await open('class');
  const loaded = [];
  page.on('request', (req) => loaded.push(new URL(req.url()).pathname));
  await panel(page, 'class').getByRole('button', { name: 'ひな形を入力欄に入れる' }).click();
  await drawn(page, 'class').waitFor();
  assert.ok(loaded.includes('/uml-worker.js'));
  page.on('dialog', (dialog) => dialog.accept());
  loaded.length = 0;
  for (const path of ['/design?view=documents', '/']) {
    await page.goto(base.origin + path + base.hash);
    await page.locator('#app-nav[data-project-state=ready]').waitFor();
  }
  assert.ok(!loaded.includes('/uml-worker.js'));
});
