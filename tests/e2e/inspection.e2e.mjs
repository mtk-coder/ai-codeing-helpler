import { existsSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { setup, launch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { updateProjects, readProjects } from '../../app/storage/projects.mjs';
import { change } from '../../app/services/projects/registry.mjs';

test('観点表の判定、変更後の再確認、別プロジェクトへの誤保存防止', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const { url } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  page.setDefaultTimeout(6000);
  let leaked = false;
  page.on('request', (req) => {
    if (req.url().split('#')[0].includes(url.hash.slice(1))) leaked = true;
  });
  const integrated = existsSync(new URL('../../front/layouts/nav.js', import.meta.url));
  const el = (selector) => page.locator(selector);
  await page.goto(url.origin + '/inspection' + url.hash);
  await el('#projects').waitFor();
  assert.ok(
    await el('#projects').evaluate(
      (a) => a.pathname === '/projects' && a.hash === a.ownerDocument.location.hash,
    ),
  );
  updateProjects(c, (db) => change(db, { action: 'create', name: '検証', directory: repo }));
  await page.reload();
  await el('#title').waitFor();
  assert.ok(await el('#start').isDisabled());
  assert.match(await el('#hint').innerText(), /対象がありません/);
  updateProjects(c, (db) => db.projects[0].records.push({ id: 'TASK-A', title: '保存' }));
  await page.reload();
  await el('#title').fill('入力確認');
  await el('#items input').fill('必須項目');
  await el('#items input').press('Enter');
  await el('#start:enabled').waitFor();
  await el('#start').press('Enter');
  await el('summary:focus').waitFor();
  const first = el('#history details').first();
  assert.match(await first.innerText(), /未確認 1/);
  const status = first.locator('select');
  assert.ok(await status.evaluate((s) => !s.validity.valid));
  await status.press('ArrowDown');
  await page.keyboard.press('Tab');
  await el('#history input:focus').fill('save.js:12');
  await page.keyboard.press('Tab');
  await el('#history textarea:focus').fill('空欄を拒否');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await first.getByText(/適合 1/).waitFor();
  updateProjects(c, (db) => {
    db.projects[0].records[0].title = '保存の変更';
  });
  await page.reload();
  await first.getByText(/要再確認/).waitFor();
  assert.ok(await status.isDisabled());
  assert.equal(await first.locator('textarea').inputValue(), '空欄を拒否');
  await el('#table').selectOption('');
  await first.getByRole('button', { name: /再確認用/ }).press('Enter');
  await el('#table:focus').waitFor();
  await el('#start').press('Enter');
  await el('#history details').nth(1).locator('summary').waitFor();
  assert.equal(await status.inputValue(), '');
  assert.equal(await first.locator('textarea').inputValue(), '');
  if (integrated) {
    await el('#app-nav a[aria-current="page"]').waitFor();
    assert.equal(
      await el('.filters').evaluate(
        (node) => node.ownerDocument.defaultView.getComputedStyle(node).display,
      ),
      'grid',
    );
    assert.equal(await el('html').evaluate((root) => root.scrollWidth > root.clientWidth), false);
  }
  updateProjects(c, (db) => change(db, { action: 'create', name: '別の作業', directory: aux }));
  await el('#start').click();
  await el('#reload').waitFor();
  assert.equal(await el('#workspace').textContent(), '');
  assert.equal(readProjects(c).projects[1].inspections, undefined);
  await el('#reload').click();
  await page.locator('#project').filter({ hasText: '別の作業' }).waitFor();
  assert.equal(await el('#history details').count(), 0);
  if (integrated) {
    const id = readProjects(c).projects[0].id;
    await el('#app-project').selectOption(id);
    await el('#project').filter({ hasText: '検証' }).waitFor();
    await el('#history details').nth(1).locator('summary').waitFor();
    await page.getByRole('link', { name: 'プロジェクト管理', exact: true }).press('Enter');
    assert.ok(
      new URL(page.url()).pathname === '/projects' && new URL(page.url()).hash === url.hash,
    );
  }
  assert.ok(!leaked);
  assert.ok(await page.evaluate(() => !localStorage.length && !sessionStorage.length));
});
