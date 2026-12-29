import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { setup, launch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { change } from '../../app/services/projects/registry.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { upsertRecord } from '../../app/core/trace.mjs';

test('専用観点表を保存して明示検査し、項目変更後の再確認とプロジェクト分離を確認する', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const { url, request } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  page.setDefaultTimeout(6000);
  // 配信側の統合前もページだけ補い、API は実サーバーで検証する。
  const integrated = (await request('/shared/nav.js')).ok;
  if (!integrated) {
    const root = new URL('../../front/pages/security/', import.meta.url);
    for (const file of ['security.html', 'ui.js', 'ui.css']) {
      const path = file === 'security.html' ? '/security' : '/static/pages/security/' + file;
      await page.route(url.origin + path, (route) =>
        route.fulfill({
          body: readFileSync(new URL(file, root)),
          contentType: file.endsWith('js')
            ? 'text/javascript'
            : file.endsWith('css')
              ? 'text/css'
              : 'text/html; charset=utf-8',
        }),
      );
    }
    await page.route('**/shared/nav.*', (route) => route.fulfill({ status: 204 }));
  }
  let inspections = 0;
  let leaked = false;
  const marker = 'synthetic-482';
  const check = (text) => {
    if (text.includes(marker) || text.includes(url.hash.slice(1))) leaked = true;
  };
  page.on('console', (msg) => check(msg.text()));
  page.on('pageerror', (error) => check(error.message));
  page.on('request', (req) => {
    check(req.url().split('#')[0]);
    if (
      req.method() === 'POST' &&
      req.url().endsWith('/api/security') &&
      req.postDataJSON().action === 'inspect'
    )
      inspections++;
  });
  const field = (id) => page.locator('#' + id);
  await page.goto(url.origin + '/security' + url.hash);
  await field('choose').waitFor();
  updateProjects(c, (db) => {
    change(db, { action: 'create', name: '別案件', directory: aux });
    change(db, { action: 'create', name: '検査用', directory: repo });
    upsertRecord(db.projects[1], {
      id: 'CHANGE-demo',
      title: '設定更新',
      digest: 'a'.repeat(64),
      status: 'proposed',
    });
  });
  await page.reload();
  if (integrated)
    await page
      .locator('#app-nav a[aria-current="page"]')
      .filter({ hasText: 'セキュリティ' })
      .waitFor();
  await field('name').fill('設定の点検');
  await page.getByRole('checkbox').first().check();
  await page.getByRole('checkbox').last().check();
  await field('save').press('Enter');
  await page.getByText('観点表を保存しました。').waitFor();
  await field('target').selectOption('CHANGE-demo');
  await field('add').click();
  await page.locator('.path').first().fill('app.js');
  await page.locator('textarea').first().fill('updateUser();');
  await page.locator('.path').last().fill('log.js');
  await page
    .locator('textarea')
    .last()
    .fill('console.log({token:"' + marker + '"});');
  await page.locator('.line').last().fill('9');
  await page.locator('.line').last().press('Enter');
  assert.equal(inspections, 0);
  await page.keyboard.press('Tab');
  assert.ok(
    await page
      .locator('textarea')
      .last()
      .evaluate((node) => node === node.ownerDocument.activeElement),
  );
  await field('inspect').press('Space');
  await page.getByText('log.js（9 行目）').waitFor();
  assert.equal(inspections, 1);
  assert.equal(await page.locator('textarea').inputValue(), '');
  assert.match(await field('results').innerText(), /再確認不要.*候補 2 件/);
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  await page.getByRole('checkbox').first().uncheck();
  assert.ok(await field('inspect').isDisabled());
  await field('save').click();
  await page.getByText(/要再確認.*候補 2 件/).waitFor();
  page.once('dialog', (dialog) => dialog.accept());
  await field('remove').click();
  await page.getByText('観点表を削除しました。').waitFor();
  assert.match(await field('results').innerText(), /設定の点検/);
  check(readFileSync(join(c.dir, 'projects.json'), 'utf8'));
  check(
    await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage, globalThis.document.body.innerText]),
    ),
  );
  assert.equal(leaked, false);
  await page.locator('textarea').fill(marker);
  if (integrated) {
    await field('app-project').selectOption({ index: 0 });
  } else {
    updateProjects(c, (db) => change(db, { action: 'switch', id: db.projects[0].id }));
    await page.reload();
  }
  await page.getByText('検査履歴はありません。').waitFor();
  assert.match(await field('project').innerText(), /別案件/);
  assert.equal(leaked, false);
  assert.equal(await field('target').locator('option').count(), 1);
  assert.equal(await page.locator('textarea').inputValue(), '');
  assert.doesNotMatch(await page.locator('main').innerText(), /設定の点検|CHANGE-demo/);
  await page.route(
    '**/api/security',
    (route) => route.fulfill({ status: 409, json: { error: marker } }),
    { times: 1 },
  );
  await page.reload();
  await field('retry').waitFor();
  check(await page.locator('main').innerText());
  assert.equal(leaked, false);
  await field('retry').click();
  await page.getByText('検査履歴はありません。').waitFor();
});
