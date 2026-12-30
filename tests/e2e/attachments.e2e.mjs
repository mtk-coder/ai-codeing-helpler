import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { setup, launch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { excel } from '../helpers/workbook.mjs';

test('日本語の添付、原本の再取得、確認後の下書きと保存を分離する', async (t) => {
  const { repo } = setup(t);
  const { url, request } = await launch(t, repo);
  const result = await request('/api/projects', {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'create', name: '設計', directory: repo }),
  });
  assert.equal(result.status, 200);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(7500);
  let external = false;
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === url.origin) return route.continue();
    external = true;
    return route.abort();
  });
  const top = url.origin + '/?taskId=TASK-00000000-0000-4000-8000-000000000001' + url.hash;
  assert.equal((await page.goto(top)).status(), 200);
  assert.equal(page.url(), top);
  assert.match(await page.locator('body').textContent(), /承認してこの工程を適用/);
  const deepLink = url.origin + '/inspection?taskId=TASK-A&purpose=test' + url.hash;
  const loaded = await page.goto(deepLink);
  assert.equal(loaded.status(), 200);
  assert.equal(page.url(), deepLink);
  assert.equal(await page.locator('body').count(), 1);
  await page.goto(url.origin + '/design' + url.hash);
  const area = page.locator('#attachments');
  const click = (name) => area.getByRole('button', { name, exact: true }).click();
  const content = page.locator('#content');
  const upload = async (name, buffer) => {
    await area
      .getByLabel(/原本（.md/)
      .setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
    await click('原本を添付');
  };
  await upload('空.md', Buffer.alloc(0));
  await area.getByText(/空ではない16 MiB/).waitFor();
  const text = '# 長文仕様\n<img src="https://example.invalid">\n' + '文'.repeat(2500);
  const bytes = Buffer.from(text);
  await upload('仕様書.md', bytes);
  await area.getByText(/仕様書.md/).waitFor();
  await click('プレビュー');
  await area.getByRole('heading', { name: '長文仕様' }).waitFor();
  assert.equal(await area.locator('img').count(), 0);
  const download = page.waitForEvent('download');
  await click('原本を取得');
  const original = await download;
  assert.equal(original.suggestedFilename(), '仕様書.md');
  assert.deepEqual(readFileSync(await original.path()), bytes);
  let message;
  async function take(accept) {
    page.once('dialog', (dialog) => {
      message = dialog.message();
      return accept ? dialog.accept() : dialog.dismiss();
    });
    await click('下書きに取り込む');
    await area.locator('fieldset:enabled').waitFor();
    assert.match(message, /下書きに反映しますか/);
  }
  await take(false);
  assert.equal(await content.inputValue(), '');
  await take(true);
  assert.equal(await content.inputValue(), text);
  assert.equal(await page.locator('#list button').count(), 0);
  await page.locator('#title').fill('資料');
  await page.locator('#save').click();
  await page.locator('#status').filter({ hasText: '保存しました。 未着手タスク' }).waitFor();
  await page.reload();
  await area.getByText('この項目の添付').waitFor();
  assert.equal(await content.inputValue(), text);
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#remove').click();
  await page.locator('#error').filter({ hasText: '参照中' }).waitFor();
  // 以降は自動計画から参照されていない旧仕様で原本保護と削除を確認する。
  updateProjects(context(repo), (db) => {
    const project = db.projects[0];
    const id = 'SPEC-old',
      title = '以前の資料',
      specIds = [id];
    project.documents.push({ id, title, specIds, sourceIds: [], type: 'SPEC', content: '旧版' });
    project.records.push({ id, title, specIds });
  });
  await page.reload();
  await page.locator('#list button').filter({ hasText: '以前の資料' }).click();
  const book = await excel();
  await upload('観点表.xlsx', book);
  await area.getByText(/観点表.xlsx/).waitFor();
  await click('プレビュー');
  await area.locator('td').first().waitFor();
  assert.equal(await area.locator('td').first().textContent(), '表題 東京 ');
  await area.getByLabel('表示・取込シート').selectOption({ label: '明細' });
  assert.equal(await area.locator('td').first().textContent(), '確認 東京 ');
  await take(true);
  assert.equal(await content.inputValue(), '確認 東京 \t\t[数式]');
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#remove').click();
  await page.locator('#error').filter({ hasText: '必要な原本を取得' }).waitFor();
  assert.equal(await page.locator('#list button').count(), 2);
  page.once('dialog', (dialog) => dialog.accept());
  await click('削除');
  await area.locator('fieldset:enabled').waitFor();
  assert.equal(await area.getByText(/観点表.xlsx/).count(), 0);
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#remove').click();
  await page.getByText('資料を削除しました。', { exact: true }).waitFor();
  await page.locator('#recovery summary').click();
  await page.locator('#orphan-files').getByText('該当する原本はありません。').waitFor();
  assert.equal(external, false);
});
