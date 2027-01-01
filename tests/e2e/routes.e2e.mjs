import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { browserTest as test } from '../helpers/browser-test.mjs';
import { setup, launch } from '../helpers/review.mjs';
import { route, screens } from '../../front/layouts/routes.js';

const localTree = existsSync(new URL('../../app/services/tasks/local-tree.mjs', import.meta.url));

for (const width of [1366, 320])
  test('作業別ルートを直接開き、履歴・再読込・案件境界を確認 ' + width, async (t) => {
    const { repo } = setup(t);
    const { url, request } = await launch(t, repo);
    await request('/api/projects', {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'create', name: '画面試験', directory: repo }),
    });
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(12000);
    let unsafe = false;
    const secret = url.hash.slice(1);
    const checks = [];
    async function check(req) {
      const target = new URL(req.url());
      const headers = await req.allHeaders();
      const localRead =
        req.method() === 'POST' &&
        target.href === url.origin + '/api/tasks/branches' &&
        headers.origin === url.origin &&
        headers.authorization === 'Bearer ' + secret &&
        headers['content-type']?.startsWith('application/json') &&
        ['localTarget', 'localOpen'].includes(req.postDataJSON()?.action);
      if (
        target.origin !== url.origin ||
        (req.method() !== 'GET' && !localRead) ||
        [target.pathname, target.search, headers.referer, req.postData()].some((value) =>
          value?.includes(secret),
        )
      )
        unsafe = true;
    }
    page.on('request', (req) => {
      checks.push(
        check(req).catch(() => {
          unsafe = true;
        }),
      );
    });
    page.on('console', (msg) => {
      if (msg.text().includes(secret)) unsafe = true;
    });
    page.on('pageerror', () => {
      unsafe = true;
    });
    const go = async (path) => {
      const response = await page.goto(url.origin + path + url.hash);
      assert.equal(response.status(), 200);
      await page.locator('#app-nav[data-project-state=ready]').waitFor();
    };
    const verify = async (key) => {
      // 履歴を読み込む構成では、リクエスト完了前に次の文書へ移動しない。
      if (key === 'branches' && localTree) {
        await page.locator('#branch-local:enabled').waitFor();
        await page.locator('.branch-name').first().waitFor();
      }
      const tab = page.locator('body[data-view="' + key + '"] .screen-links [aria-current=page]');
      await tab.waitFor();
      // /api/pages の応答でリンクが作り直される。現行要素の検索と色の取得を同じ処理で行う。
      const colors = await tab.evaluateAll((links) =>
        links.map((el) => {
          const { color, backgroundColor } = globalThis.getComputedStyle(el);
          return color !== backgroundColor;
        }),
      );
      assert.deepEqual(colors, [true]);
      assert.ok(new URL(page.url()).hash === url.hash);
      assert.ok(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        ),
      );
      assert.ok(
        await page
          .locator('main [data-panel]')
          .evaluateAll(
            (panels, key) =>
              panels.every(
                (panel) =>
                  panel.dataset.panel.split(' ').includes(key) || !panel.getClientRects().length,
              ),
            key,
          ),
      );
    };
    await go('/');
    await page.locator('#destinations a[href*="view=branches"]').click();
    await verify('branches');
    await page.locator('#branch-local:visible, #branch-open:visible').first().waitFor();
    assert.ok(await page.locator('#plan').isHidden());
    await page.locator('#app-footer a[href^="/#"]').click();
    await page.locator('#destinations a[href*="view=cli"]').click();
    await verify('cli');
    await page.locator('#refresh').waitFor();
    await page.locator('.screen-links a[href*=git]').click();
    await verify('git');
    await page.locator('#refresh-git').waitFor();
    await page.goBack();
    await verify('cli');
    await page.goForward();
    await verify('git');
    await page.reload();
    await verify('git');
    for (const [path, entries] of screens) {
      for (const key of Object.keys(entries)) {
        await go(route(path, key));
        await verify(key);
      }
    }
    await go('/tasks?view=branches&planId=missing');
    await page.locator('#message.error').waitFor();
    assert.equal(await page.locator('#branch-local:visible, #branch-open:visible').count(), 0);
    await go('/testing?step=test&projectId=old');
    await page.locator('#status').filter({ hasText: 'リンク先' }).waitFor();
    assert.ok(await page.locator('#workspace').isHidden());
    for (const path of [
      '/tasks?view=unknown',
      '/review?view=git&view=cli',
      '/testing?step=impact',
    ]) {
      await go(path);
      assert.ok(await page.locator('main').isHidden());
      await page.getByText(/指定された画面はありません/).waitFor();
    }
    await Promise.all(checks);
    assert.equal(unsafe, false);
  });
