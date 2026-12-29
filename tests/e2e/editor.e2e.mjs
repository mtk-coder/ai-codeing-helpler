import { setupAiNavigation } from '../helpers/ai-navigation.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { setup, launch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';

for (const [path, endpoint, field, key] of [
  ['/inspection', '/api/inspection', '#items textarea', 'checklists'],
  ['/ai-rules.html', '/api/ai-rules', '#text', 'rules'],
]) {
  test(path + ' 保存中の連打と保存応答喪失後の再送で重複登録しない', async (t) => {
    const { repo } = setup(t);
    updateProjects(context(repo), (db) => {
      db.activeProjectId = 'PROJECT-A';
      db.projects.push({ id: db.activeProjectId, name: '検証', records: [], links: [] });
    });
    const { url, request } = await launch(t, repo);
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    if (path === '/ai-rules.html') await setupAiNavigation(page);
    page.setDefaultTimeout(5000);
    await page.goto(url.origin + path + url.hash);
    await page.getByText('検証', { exact: true }).waitFor();
    const editor = page.locator('#editor');
    const title = page.locator('#title');
    const status = page.locator('#message, #status');
    const entries = async () => (await (await request(endpoint)).json())[key];
    await title.fill(' ');
    await page.locator(field).fill('入力を確認');
    await editor.evaluate((form) => form.requestSubmit());
    await status.getByText(/入力してください/).waitFor();
    assert.equal((await entries()).length, 0);
    await title.fill('一つ目');
    await editor.evaluate((form) => {
      form.requestSubmit();
      form.requestSubmit();
    });
    await status.getByText(/保存しました/).waitFor();
    assert.equal((await entries()).length, 1);
    if (path === '/inspection') await page.selectOption('#table', '');
    await title.fill('二つ目');
    await page.locator(field).fill('出力を確認');
    await page.route(
      '**' + endpoint,
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
    await editor.evaluate((form) => form.requestSubmit());
    await status.getByText(/再読込/).waitFor();
    await editor.evaluate((form) => form.requestSubmit());
    assert.equal(await editor.evaluate((form) => !!form.closest('[inert]')), true);
    await page.reload();
    await page.getByText('検証', { exact: true }).waitFor();
    assert.equal(await page.locator('#table option, #item option').count(), 3);
    assert.deepEqual(
      (await entries()).map((x) => x.title),
      ['一つ目', '二つ目'],
    );
  });
}
