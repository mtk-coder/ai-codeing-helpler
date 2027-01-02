import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { browserTest } from '../helpers/browser-test.mjs';
import { setup, launch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

// 合成の案件だけを使う。コピーは模擬に差し替え、実際のクリップボードに触れない。
async function open(t, width, path) {
  const { repo } = setup(t);
  const c = context(repo);
  const record = (id, title, type) => ({ id, title, specIds: [], ...(type && { type }) });
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-A';
    db.projects.push({
      id: 'PROJECT-A',
      name: '合成の案件',
      directory: repo,
      links: [],
      records: [
        record('TASK-a', '作業'),
        record('RULE-a', '規約'),
        record('TEMPLATE-a', '雛形'),
        record('CHECKLIST-a', '観点表'),
      ],
      checklists: [
        {
          id: 'CHECKLIST-a',
          purpose: 'test',
          title: '観点表',
          items: [{ id: 'ITEM-a', text: '既存' }],
        },
      ],
      aiRules: {
        rules: [{ id: 'RULE-a', title: '規約', text: '規約本文' }],
        templates: [{ id: 'TEMPLATE-a', title: '雛形', text: '雛形本文' }],
        instructions: [],
      },
    });
  });
  const { url } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(10000);
  await page.addInitScript(() => {
    globalThis.copies = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText: async (text) => globalThis.copies.push(text) },
    });
  });
  await page.goto(url.origin + path + url.hash);
  const $ = (id) => page.locator('#' + id);
  return {
    c,
    page,
    $,
    project: () => readProjects(c).projects[0],
    change: (edit) => updateProjects(c, (db) => edit(db.projects[0])),
    // 条件に合う最初の要求だけを止め、届いたことを確かめてから順番を進める。
    async hold(match) {
      const reached = Promise.withResolvers();
      const released = Promise.withResolvers();
      let held = false;
      await page.route('**/api/**', async (route) => {
        if (held || !match(route.request())) return route.fallback();
        held = true;
        reached.resolve();
        await released.promise;
        await route.continue();
      });
      return { reached: reached.promise, release: released.resolve };
    },
    leave: () => page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('blur'))),
    async back() {
      const confirmed = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/projects');
      await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
      await confirmed;
    },
    copies: () => page.evaluate(() => globalThis.copies),
    // スクロールせずに案内の全体を読めて、ほかの要素に隠れていないことを確かめる。
    async visible(id, shot) {
      const box = await page.evaluate((selector) => {
        const { document, innerHeight, innerWidth } = globalThis;
        const element = document.querySelector(selector);
        const { top, bottom, left, right } = element.getBoundingClientRect();
        const at = (y) => element.contains(document.elementFromPoint((left + right) / 2, y));
        return {
          inside: top >= 0 && bottom <= innerHeight && left >= 0 && right <= innerWidth,
          uncovered: at(top + 4) && at(bottom - 4),
          wide: document.documentElement.scrollWidth > innerWidth,
          top,
          bottom,
        };
      }, id);
      if (process.env.ACH_SHOTS)
        await page.screenshot({ path: join(process.env.ACH_SHOTS, shot + '-' + width + '.png') });
      assert.ok(box.inside && box.uncovered && !box.wide, id + JSON.stringify(box));
    },
  };
}
const posting = (action) => (request) =>
  request.method() === 'POST' && request.postDataJSON()?.action === action;
const focused = (page) => page.evaluate(() => globalThis.document.activeElement.id);

async function instruct(t, width) {
  const ui = await open(t, width, '/ai-rules.html');
  const { page, $ } = ui;
  await page.locator('#rules input').check();
  await $('request').fill('合成の依頼文');
  await $('allowed').fill('src/');
  await $('generate').click();
  await $('feedback')
    .getByText(/指示を作成しました/)
    .waitFor();
  return ui;
}
const revise = (project) => (project.aiRules.rules[0].text = '変更した規約');

for (const width of [1280, 360]) {
  browserTest(
    'コピー中に画面を離れて戻ると、自動でコピーせず理由と次の操作を示す ' + width,
    async (t) => {
      const ui = await instruct(t, width);
      const { page, $ } = ui;
      let held = await ui.hold(posting('preview'));
      await $('copy').click();
      await held.reached;
      await ui.leave();
      await ui.back();
      await $('withdrawal')
        .getByText(/まだコピーしていません.*もう一度押して/)
        .waitFor();
      held.release();
      assert.deepEqual(await ui.copies(), []);
      assert.equal(await focused(page), 'withdrawn');
      await ui.visible('#withdrawn', 'copy-again');
      await $('copy').click();
      await $('notice').getByText('全文をコピーしました。').waitFor();
      assert.deepEqual(await ui.copies(), [await $('preview').inputValue()]);

      held = await ui.hold(posting('preview'));
      await $('copy').click();
      await held.reached;
      await ui.leave();
      ui.change(revise);
      await ui.back();
      await $('withdrawal')
        .getByText(/内容が変わりました.*コピーしていません/)
        .waitFor();
      held.release();
      assert.equal(await focused(page), 'withdrawn');
      await ui.visible('#withdrawn', 'copy-withdrawn');
      assert.equal((await ui.copies()).length, 1);
      assert.equal(await $('preview').inputValue(), '');
      assert.equal(await $('request').inputValue(), '合成の依頼文');
      await $('dismiss').click();
      assert.equal(await focused(page), 'generate');
    },
  );

  browserTest(
    '自動の再確認では入力位置と画面の位置を保ち、取り下げの案内を見せる ' + width,
    async (t) => {
      const ui = await instruct(t, width);
      const { page, $ } = ui;
      const place = () =>
        page.evaluate(() => {
          const { activeElement } = globalThis.document;
          return [
            activeElement.id,
            activeElement.selectionStart,
            Math.round(activeElement.getBoundingClientRect().top),
          ];
        });
      await $('request').click();
      await $('request').evaluate((field) => field.setSelectionRange(2, 2));
      const before = await place();
      await ui.leave();
      await ui.back();
      await page.locator('#copy:enabled').waitFor();
      assert.deepEqual(await place(), before);
      await ui.leave();
      ui.change(revise);
      await ui.back();
      await $('withdrawal')
        .getByText(/取り下げました.*もう一度作成/)
        .waitFor();
      assert.deepEqual(await place(), before);
      await ui.visible('#withdrawn', 'idle-withdrawn');
      assert.deepEqual(await ui.copies(), []);
      // 案内を閉じずに Tab で両方向へ移動し、移った先が案内に隠れないことを確かめる。
      for (const key of ['Tab', 'Shift+Tab']) {
        const seen = new Set();
        for (let i = 0; i < 40; i++) {
          await page.keyboard.press(key);
          const at = await page.evaluate(() => {
            const { document, innerHeight } = globalThis;
            const { activeElement: element } = document;
            const notice = document.getElementById('withdrawn');
            if (!document.getElementById('workspace').contains(element)) return null;
            if (notice.contains(element)) return { id: 'notice' };
            const box = element.getBoundingClientRect();
            const cover = notice.getBoundingClientRect();
            return {
              id: element.id || element.closest('[id]').id + ' ' + element.tagName,
              covered: Math.min(box.bottom, cover.bottom) - Math.max(box.top, cover.top),
              inside: box.top > -1 && box.bottom < innerHeight + 1,
            };
          });
          if (!at) break;
          seen.add(at.id);
          if (at.id !== 'notice') assert.ok(at.covered <= 0 && at.inside, key + JSON.stringify(at));
          if (key === 'Tab' && at.id === 'allowed') await ui.visible('#allowed', 'tab-allowed');
        }
        for (const id of key === 'Tab'
          ? ['allowed', 'denied', 'files', 'lines', 'generate', 'preview', 'notice', 'review']
          : ['preview', 'lines', 'allowed', 'request', 'template'])
          assert.ok(seen.has(id), key + id);
      }
    },
  );

  browserTest(
    '登録前に画面を離れて戻ると、登録していないことを示し、やり直すと1件だけ登録する ' + width,
    async (t) => {
      const ui = await open(t, width, '/knowledge');
      const { page, $ } = ui;
      await $('create').locator('summary').click();
      await page.locator('#record [name=category]').selectOption('bug');
      for (const name of ['title', 'cause', 'solution'])
        await page.locator('#record [name=' + name + ']').fill('合成の' + name);
      const register = page.getByRole('button', { name: '登録する', exact: true });
      const held = await ui.hold((request) => request.url().endsWith('/api/projects'));
      await register.click();
      await held.reached;
      await ui.back();
      await page
        .locator('#record [role=alert]')
        .getByText(/登録していません/)
        .waitFor();
      held.release();
      assert.ok(
        await page.evaluate(() =>
          globalThis.document.activeElement.matches('#record [role=alert]'),
        ),
      );
      await ui.visible('#record [role=alert]', 'knowledge-unsaved');
      assert.equal(await page.locator('#record [name=title]').inputValue(), '合成のtitle');
      const saved = () => ui.project().records.filter((row) => row.type === 'knowledge').length;
      assert.equal(saved(), 0);
      await register.click();
      await $('status').getByText('登録しました。').waitFor();
      assert.equal(saved(), 1);
      await ui.visible('#status', 'knowledge-saved');

      // 続けて観点表に追加し、送信後に画面を離れる。
      await page.locator('.proposal summary').click();
      const form = page.locator('.proposal form');
      await form.locator('textarea').fill('合成の観点');
      await form.locator('select').selectOption('CHECKLIST-a');
      await form.locator('button').click();
      const sent = await ui.hold(posting('addItem'));
      await page.locator('dialog .primary').click();
      await sent.reached;
      await ui.back();
      sent.release();
      await form.getByText(/追加しました/).waitFor();
      await ui.visible('.proposal form [role=status]', 'knowledge-added');
      assert.equal(ui.project().checklists[0].items.length, 2);
      assert.equal(await form.locator('textarea').inputValue(), '合成の観点');
    },
  );
}

for (const width of [1280, 360])
  browserTest(
    '登録の送信後に案件を確認できなくなっても、入力を残して一覧で確かめられる ' + width,
    async (t) => {
      const ui = await open(t, width, '/knowledge');
      const { page, $ } = ui;
      await $('create').locator('summary').click();
      await page.locator('#record [name=category]').selectOption('bug');
      for (const name of ['title', 'cause', 'solution'])
        await page.locator('#record [name=' + name + ']').fill('合成の' + name);
      const held = await ui.hold(
        (request) => request.method() === 'POST' && request.url().endsWith('/api/knowledge'),
      );
      await page.getByRole('button', { name: '登録する', exact: true }).click();
      await held.reached;
      const offline = (route) => route.abort();
      await page.route('**/api/projects', offline);
      await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
      await $('outcome')
        .getByText(/登録できたかどうか、まだ分かりません/)
        .waitFor();
      assert.equal(await focused(page), 'outcome');
      await ui.visible('#recovery', 'knowledge-unknown');
      assert.equal(await page.locator('#record [name=title]').inputValue(), '合成のtitle');
      held.release();
      await $('outcome')
        .getByText(/事例は登録済みです/)
        .waitFor();
      await page.unroute('**/api/projects', offline);
      await $('recover').click();
      await $('status').getByText('登録しました。').waitFor();
      await page.locator('#results section').waitFor();
      assert.equal(ui.project().records.filter((row) => row.type === 'knowledge').length, 1);
    },
  );
