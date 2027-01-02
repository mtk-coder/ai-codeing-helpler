import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { reviewPage, reviewWorkspace } from '../helpers/review-browser.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

const shots = process.env.SCREENSHOT_DIR;

test('工程確認から非機能要件へ移り、キーボードで入力・保存して抜けを減らす', async (t) => {
  const { repo, registry, launch } = reviewWorkspace(t);
  // 非機能要件の欄がない、以前の版の案件。
  updateProjects(registry, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects.push({
      id: 'PROJECT-a',
      name: '合成案件',
      directory: repo,
      records: [],
      links: [],
    });
  });
  const { url } = await launch();
  const page = await reviewPage(t, { viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10000);
  const fits = () =>
    page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth);
  const shot = async (name) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, name + '.png'), fullPage: true });
  };
  const spec = page.locator('#phase-results details').first();
  const check = async () => {
    await page.goto('about:blank');
    await page.goto(url.origin + '/tasks?view=list' + url.hash);
    await page.locator('#check-phase').click();
    await spec.locator('summary').click();
  };
  await check();
  await spec.getByText('非機能要件は未入力').waitFor();
  const missing = spec.locator('li', { hasText: '仕様書が未登録' });
  assert.equal(await missing.getByRole('link', { name: '仕様を確認' }).count(), 1);
  await spec.getByRole('link', { name: '非機能要件を入力' }).click();
  await page.getByText('まだ入力していません').waitFor();
  assert.ok(page.url().includes('view=nonfunctional'));
  assert.equal(await page.locator('#editor').isVisible(), false);
  const area = page.locator('#nonfunctional');
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    assert.equal(await area.locator('fieldset').count(), 6);
    assert.ok(await fits());
    await shot('input-empty-' + width);
  }

  // マウスを使わずに、選択・入力・保存を行う。
  const first = area.getByRole('combobox').first();
  await first.focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await first.inputValue(), 'needed');
  await page.keyboard.press('Tab');
  await page.keyboard.type('4時間以内に再開');
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await area.locator('#nonfunctional-security').focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
  const save = area.getByRole('button', { name: '非機能要件を保存' });
  await save.focus();
  await page.keyboard.press('Enter');
  const status = area.getByRole('status');
  await status.getByText(/保存しました。まだ決まっていない分類/).waitFor();
  assert.ok(await save.evaluate((node) => node === globalThis.document.activeElement));
  const button = await save.boundingBox();
  const result = await status.boundingBox();
  assert.ok(result.y - (button.y + button.height) < 40);
  const saved = () => readProjects(registry).projects[0].nonfunctional.items;
  assert.deepEqual(saved().availability, {
    decision: 'needed',
    target: '4時間以内に再開',
    reason: '',
  });
  assert.equal(saved().performance.decision, 'needed');
  assert.equal(saved().security.decision, 'undecided');
  assert.deepEqual(saved().migration, { decision: '', target: '', reason: '' });
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await fits());
    await shot('input-saved-' + width);
  }

  // 未保存の入力があるときだけ、移る前に確認する。
  let asked = 0;
  page.on('dialog', async (dialog) => {
    asked++;
    await dialog.dismiss();
  });
  const target = area.locator('#nonfunctional-availability-target');
  const documents = page.locator('.screen-links a', { hasText: '設計資料' });
  await target.fill('未保存の値');
  await documents.click();
  assert.equal(asked, 1);
  assert.equal(await target.inputValue(), '未保存の値');
  await save.click();
  await status.getByText(/保存しました/).waitFor();
  await documents.click();
  await page.locator('#editor').waitFor();
  assert.equal(asked, 1);
  assert.equal(await area.isVisible(), false);

  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await check();
    await spec.getByText('非機能要件「可用性」：必要・目標値あり').waitFor();
    await spec.getByText('非機能要件「性能・拡張性」：必要だが目標値が空').waitFor();
    await spec.getByText('非機能要件「セキュリティ」：未定').waitFor();
    assert.ok(await fits());
    await shot('gate-' + width);
  }
});
