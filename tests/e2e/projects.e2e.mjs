import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { setup, launch } from '../helpers/review.mjs';

test('プロジェクト画面で登録・編集・切替・解除する', async (t) => {
  const { repo, aux, file } = setup(t);
  const { url } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(url.origin + '/projects' + url.hash);
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  async function add(name, path) {
    await page.getByLabel('プロジェクト名').fill(name);
    await page.getByLabel('ディレクトリの絶対パス').fill(path);
    await click('登録して切替');
    await page.getByRole('button', { name, exact: true }).waitFor();
  }
  await add('一つ目', repo);
  await page.getByLabel('言語').fill('JS');
  await click('変更を保存');
  await page.getByText('保存しました。', { exact: true }).waitFor();
  await click('＋ 新規登録');
  await add('二つ目', aux);
  await click('一つ目');
  await page.getByText('切り替えました。', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('言語').inputValue(), 'JS');
  page.once('dialog', (dialog) => dialog.accept());
  await click('登録解除');
  await page.getByText('登録を解除しました。', { exact: true }).waitFor();
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
});
