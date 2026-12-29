import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { setup, launch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';

test('AI指示を狭幅で編集・確認・記録し、タスクやプロジェクト間で混在させない', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const { url, request } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  page.setDefaultTimeout(7000);
  const $ = (id) => page.locator('#' + id);
  const leaks = [];
  page.on('request', (req) => {
    const target = new URL(req.url());
    if (
      target.origin !== url.origin ||
      target.search.includes(url.hash.slice(1)) ||
      req.postData()?.includes(url.hash.slice(1))
    )
      leaks.push(req.method());
  });
  await page.goto(url.origin + '/ai-rules.html' + url.hash);
  await $('projects').waitFor();
  assert.equal(await $('workspace').isVisible(), false);
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-A';
    db.projects.push(
      {
        id: 'PROJECT-A',
        directory: repo,
        name: '作業先',
        records: ['a', 'b'].map((id) => ({ id: 'TASK-' + id, title: id, specIds: [] })),
        links: [],
      },
      { id: 'PROJECT-B', directory: aux, name: '別の作業先', records: [], links: [] },
    );
  });
  await page.reload();
  await $('missing').waitFor();
  for (const kind of ['RULE', 'TEMPLATE']) {
    await $('kind').selectOption(kind);
    await $('title').fill(kind);
    await $('text').fill('本文');
    await $('save').press('Enter');
    await $('status')
      .getByText(/保存しました/)
      .waitFor();
    await $('item').selectOption({ index: 1 });
    assert.equal(await $('text').inputValue(), '本文');
    await $('text').fill(kind + ' 更新後');
    await $('save').click();
    await $('status')
      .getByText(/保存しました/)
      .waitFor();
  }
  await $('ai').selectOption('Claude');
  await $('request').fill('確認する');
  await $('allowed').fill('src/');
  await $('denied').fill('src/private/');
  await $('generate').click();
  await $('feedback')
    .getByText(/規約を選択/)
    .waitFor();
  await page.keyboard.press('Space');
  await $('generate').press('Enter');
  await $('feedback')
    .getByText(/Claude/)
    .waitFor();
  const preview = await $('preview').inputValue();
  assert.match(preview, /TEMPLATE 更新後[\s\S]*RULE 更新後[\s\S]*src\/private/);
  await $('copy').press('Enter');
  await $('notice')
    .getByText(/コピー/)
    .waitFor();
  await $('record').press('Enter');
  await $('notice')
    .getByText(/記録しました/)
    .waitFor();
  await page.locator('#history summary').press('Enter');
  assert.equal(await page.locator('#history textarea').inputValue(), preview);
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  await $('task').selectOption('TASK-b');
  await $('history')
    .getByText(/記録はありません/)
    .waitFor();
  assert.equal(await $('request').inputValue(), '');
  for (const kind of ['RULE', 'TEMPLATE']) {
    await $('kind').selectOption(kind);
    await $('item').selectOption({ index: 1 });
    page.once('dialog', (dialog) => dialog.accept());
    await $('remove').click();
    await $('status')
      .getByText(/削除しました/)
      .waitFor();
  }
  await $('task').selectOption('TASK-a');
  await page.locator('#history summary').click();
  assert.equal(await page.locator('#history textarea').inputValue(), preview);
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-B';
  });
  await $('title').fill('別の対象には保存しない');
  await $('text').fill('本文');
  await $('save').click();
  await $('state')
    .getByText(/作業対象/)
    .waitFor();
  assert.equal(await $('workspace').isVisible(), false);
  assert.deepEqual((await (await request('/api/ai-rules')).json()).templates, []);
  await page.reload();
  await $('project').getByText('別の作業先').waitFor();
  assert.equal(await $('title').inputValue(), '');
  assert.deepEqual(leaks, []);
});
