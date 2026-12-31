import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { catalog, sourceSwitches } from '../../app/services/review/tools.mjs';
import { setup } from '../helpers/review.mjs';
import { isolated, serve } from '../helpers/sqlite.mjs';

test('Tool設定は開閉・個別変更・再起動と案件切替を分離する', async (t) => {
  const { repo, aux } = isolated(t, setup);
  const second = setup(t);
  let srv = await serve(t, aux);
  const create = async (directory, name) => {
    const r = await srv.request('/api/projects', { action: 'create', directory, name });
    assert.equal(r.status, 200);
  };
  await create(repo, '最初');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  let writes = 0;
  page.on('request', (req) => {
    if (req.method() === 'POST') writes++;
  });
  const open = async () => {
    await page.goto(srv.url.origin + '/settings' + srv.url.hash);
    await page.locator('#tool-list input').first().waitFor();
  };
  await open();
  const boxes = page.locator('#tool-list input, #tool-sources input');
  const names = [...catalog, ...sourceSwitches].map((tool) => tool.name);
  assert.deepEqual(await boxes.evaluateAll((items) => items.map((item) => item.value)), names);
  const proposals = page.locator('#tool-sources input[value="generate_test_cases"]');
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    for (let i = 0; i < names.length; i++) {
      const box = boxes.nth(i);
      const detail = page.locator('#tool-fields div > div > details').nth(i);
      const summary = detail.locator('summary');
      await summary.press('Enter');
      assert.match(await detail.innerText(), /例.*オフ時/s);
      assert.equal(await box.isChecked(), true);
      await box.press('Space');
      assert.equal(await box.isChecked(), false);
      assert.equal(await detail.getAttribute('open'), '');
      await summary.press('Space');
      assert.equal(await box.isChecked(), false);
      await box.press('Space');
    }
    const first = boxes.first();
    const label = first.locator('..');
    assert.ok((await label.boundingBox()).height >= 32);
    await label.click();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    assert.ok(await first.evaluate((input) => input.matches(':focus-visible')));
    assert.notEqual(
      await first.evaluate((input) => globalThis.getComputedStyle(input).outlineStyle),
      'none',
    );
    assert.ok(!(await first.isChecked()));
    await first.evaluate((input) => (input.indeterminate = true));
    assert.match(await first.ariaSnapshot(), /checkbox ".+" \[checked=mixed\]/);
    assert.equal(
      await first.evaluate(
        (input) => globalThis.getComputedStyle(input, '::before').borderTopWidth,
      ),
      '3px',
    );
    await first.evaluate((input) => (input.disabled = true));
    await label.evaluate((element) => element.click());
    assert.ok(!(await first.isChecked()));
    assert.equal(
      await first.evaluate((input) => globalThis.getComputedStyle(input).borderStyle),
      'dashed',
    );
    await first.evaluate((input) => (input.disabled = false));
    await page.emulateMedia({ forcedColors: 'active' });
    assert.equal(
      await first.evaluate((input) => globalThis.getComputedStyle(input).appearance),
      'auto',
    );
    await first.press('Space');
    assert.ok(await first.isChecked());
    assert.ok(await first.evaluate((input) => !input.indeterminate));
    await page.emulateMedia({ forcedColors: 'none' });
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
  }
  assert.equal(writes, 0);
  const trace = page.locator('#tool-list input[value="check_traceability"]');
  const gate = page.locator('#tool-list input[value="check_phase_gate"]');
  await gate.uncheck();
  await boxes.nth(4).uncheck();
  await proposals.uncheck();
  await trace.uncheck();
  const save = page.locator('#save-tools');
  await save.click();
  await page
    .locator('#tool-status')
    .getByText(/保存しました/)
    .waitFor();
  assert.equal(writes, 1);
  await srv.stop();
  srv = await serve(t, aux);
  await open();
  assert.equal(await boxes.nth(4).isChecked(), false);
  assert.equal(await proposals.isChecked(), false);
  assert.equal(await trace.isChecked(), false);
  assert.equal(await gate.isChecked(), false);
  assert.equal(await page.locator('#tool-list input:checked').count(), catalog.length - 3);
  await create(second.repo, '次');
  await save.click();
  await page.getByText(/保存を確認できません/).waitFor();
  await page.reload();
  await boxes.first().waitFor();
  assert.equal(await proposals.isChecked(), true);
  assert.equal(await page.locator('#tool-list input:checked').count(), catalog.length);
});
