import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { setup } from '../helpers/review.mjs';
import { isolated, serve } from '../helpers/sqlite.mjs';

test('工程確認は計画なしでも不足と解消先を表示し、オフなら根拠を表示しない', async (t) => {
  const { repo, aux } = isolated(t, setup);
  const srv = await serve(t, aux);
  assert.equal(
    (await srv.request('/api/projects', { action: 'create', directory: repo, name: '工程試験' }))
      .status,
    200,
  );
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const open = () => page.goto(srv.url.origin + '/tasks?view=list' + srv.url.hash);
  await open();
  const results = page.locator('#phase-results');
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await page.locator('#check-phase').click();
    await results.getByText(/仕様.*不足/).waitFor();
    await results.locator('summary').first().click();
    assert.ok(
      (await results.locator('details > a').first().getAttribute('href')).startsWith(
        '/design?view=documents#',
      ),
    );
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
  }
  await page.goto(srv.url.origin + '/settings?view=tools' + srv.url.hash);
  await page.locator('input[value="check_phase_gate"]').uncheck();
  await page.locator('#save-tools').click();
  await page
    .locator('#tool-status')
    .getByText(/保存しました/)
    .waitFor();
  await open();
  await page.locator('#check-phase').click();
  await results.getByText('Tool設定').waitFor();
  assert.equal(await results.locator('details').count(), 0);
});
