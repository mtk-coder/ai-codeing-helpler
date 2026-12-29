import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { setup, launch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';

test('計画から生成し、循環を修正して中断・再開し、進捗を保存する', async (t) => {
  if (!existsSync(new URL('../../front/layouts/nav.js', import.meta.url)))
    return t.skip('共通ナビと /tasks 配信の導入後に実行');
  const { repo, aux } = setup(t);
  const c = context(repo);
  const { url } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const at = (id) => page.locator('main #' + id);
  const wait = (id, text) => at(id).filter({ hasText: text }).waitFor();
  const click = (id) => at(id).click();
  await page.goto(url.origin + '/tasks' + url.hash);
  await at('projects').waitFor();
  await page.locator('#app-nav a[aria-current="page"]').filter({ hasText: 'タスク' }).waitFor();
  const id = 'PLAN-a';
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects.push({ id: 'PROJECT-b', name: '別作業', directory: aux, records: [], links: [] });
    db.projects.push({
      id: db.activeProjectId,
      name: '試作',
      directory: repo,
      plans: [
        {
          id,
          title: '登録',
          specIds: [],
          steps: [
            { id: 'STEP-a', title: '入力', dependsOn: [] },
            { id: 'STEP-b', title: '保存処理', dependsOn: ['STEP-a'] },
          ],
        },
      ],
      records: [{ id, title: '登録', specIds: [] }],
      links: [],
    });
  });
  await click('refresh');
  await wait('list', 'タスクはありません');
  await at('generate').press('Enter');
  await wait('list', '完了待ち：入力');
  const box = at('dependencies').locator('input');
  await box.check();
  await click('save');
  await wait('message', '循環');
  assert.ok(await box.isChecked());
  await box.uncheck();
  await at('title').fill('検証');
  await at('status').selectOption('in_progress');
  await click('save');
  await at('checked').fill('画面\n入力値');
  await at('remaining').fill('例外');
  await at('pause').locator('button').click();
  await wait('checkpoint', '中断中');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.reload();
  await wait('notes', '入力値');
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  await click('resume');
  await wait('checkpoint', '再開時の記録');
  await wait('notes', '例外');
  await at('status').selectOption('done');
  await click('save');
  await wait('summary', '50%');
  await click('add');
  await at('title').fill('追加確認');
  await click('save');
  await wait('summary', '33%');
  page.once('dialog', (dialog) => dialog.accept());
  await click('remove');
  await wait('summary', '50%');
  await page.reload();
  await wait('list', '検証');
  assert.doesNotMatch(await at('list').innerText(), /完了待ち|追加確認/);
  await page.locator('#app-project').selectOption('PROJECT-b');
  await wait('message', '実装計画がありません');
  assert.equal(await at('project').innerText(), '別作業');
  assert.ok(await at('workspace').isHidden());
});

test('作成応答の喪失時は一覧を確認するまで再送しない', async (t) => {
  if (!existsSync(new URL('../../front/layouts/nav.js', import.meta.url)))
    return t.skip('共通ナビと /tasks 配信の導入後に実行');
  const { repo } = setup(t);
  const c = context(repo);
  const projectId = 'PROJECT-a',
    planId = 'PLAN-b';
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
    const plans = ['PLAN-a', planId].map((id) => ({ id, title: id, specIds: [], steps: [] }));
    db.projects.push({
      id: projectId,
      name: '試作',
      directory: repo,
      plans,
      records: plans.map(({ id, title, specIds }) => ({ id, title, specIds })),
      links: [],
    });
  });
  const { url, request } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const at = (id) => page.locator('main #' + id);
  const wait = (id, text) => at(id).filter({ hasText: text }).waitFor();
  await page.goto(url.origin + '/tasks' + url.hash);
  await wait('list', 'タスクはありません');
  const query = '/api/tasks?' + new URLSearchParams({ projectId, planId });
  const stored = async () => (await (await request(query)).json()).tasks;
  await Promise.all([
    page.waitForResponse((r) => r.url() === url.origin + query),
    at('plan').selectOption(planId),
  ]);
  await wait('list', 'タスクはありません');
  let posts = 0,
    reads = 0,
    failRead = true,
    committed;
  await page.route('**/api/tasks*', async (route) => {
    if (route.request().method() === 'POST') {
      if (++posts === 1) {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        committed = (await response.json()).tasks[0].id;
        return route.abort('failed');
      }
    } else {
      assert.equal(route.request().url(), url.origin + query);
      reads++;
      if (failRead) return route.abort('failed');
    }
    return route.continue();
  });
  await at('title').fill('同名');
  await at('save').click();
  await wait('message', '一覧の取得に失敗');
  async function blocked() {
    assert.ok(await at('save').isHidden());
    await page.keyboard.press('Enter');
    await at('save').evaluate((button) => button.click());
    await at('edit').evaluate((form) => form.requestSubmit());
    assert.equal(posts, 1);
    assert.deepEqual(
      (await stored()).map((task) => task.id),
      [committed],
    );
  }
  await blocked();
  assert.ok(await at('confirm-result').isHidden());
  await at('retry').click();
  await wait('message', '一覧の取得に失敗');
  await blocked();
  assert.equal(reads, 2);
  failRead = false;
  await at('retry').click();
  await wait('latest', committed);
  await blocked();
  assert.equal(reads, 3);
  await at('confirm-result').click();
  await wait('list', committed);
  assert.equal(posts, 1);
  await at('add').click();
  await at('title').fill('同名');
  await at('title').press('Enter');
  await wait('message', '保存しました');
  const saved = await stored();
  assert.equal(posts, 2);
  assert.deepEqual(
    saved.map((task) => task.title),
    ['同名', '同名'],
  );
  assert.equal(new Set(saved.map((task) => task.id)).size, 2);
});
