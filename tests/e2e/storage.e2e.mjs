import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, realpathSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setup } from '../helpers/review.mjs';
import { isolated, serve } from '../helpers/sqlite.mjs';

test('設定で空フォルダを確認してキャンセル、変更、再起動', async (t) => {
  const { aux, repo } = isolated(t, setup);
  const home = realpathSync(aux),
    folder = join(home, '保存先'),
    path = join(folder, 'projects.sqlite');
  mkdirSync(folder);
  const server = await serve(t, home);
  const create = await server.request('/api/projects', {
    action: 'create',
    name: '再起動確認',
    directory: repo,
  });
  assert.equal(create.status, 200);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 800 } });
  page.setDefaultTimeout(10000);
  const open = async (s) => page.goto(s.url.origin + '/settings' + s.url.hash);
  await open(server);
  const choose = page.locator('#choose-store'),
    field = page.locator('#store-folder');
  await field.fill(repo);
  await choose.click();
  await page.getByText(/空の専用フォルダを選んで/).waitFor();
  await field.fill(folder);
  await choose.click();
  await page.locator('#store-check').waitFor();
  assert.equal(await page.locator('#next-store').textContent(), path);
  await page.locator('#cancel-store').click();
  await page.getByText(/取り消しました/).waitFor();
  assert.equal(existsSync(path), false);
  await choose.click();
  await page.locator('#move-store').click();
  await page.getByText(/保存先を変更しました/).waitFor();
  await server.stop();
  const restarted = await serve(t, home, repo, repo);
  await open(restarted);
  await page.getByText(path, { exact: true }).waitFor();
  assert.equal(await page.locator('#current-store').textContent(), path);
  await page.goto(restarted.url.origin + '/projects' + restarted.url.hash);
  await page.locator('#list button[aria-label="再起動確認"][aria-current="true"]').waitFor();
  await restarted.stop();
});
