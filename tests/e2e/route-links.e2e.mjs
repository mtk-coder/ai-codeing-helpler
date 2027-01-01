import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { context } from '../../app/integrations/git.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { chromium } from 'playwright';
import { setup, launch } from '../helpers/review.mjs';

async function fixture(t, width) {
  const { repo } = setup(t);
  const c = context(repo);
  const plan = { id: 'PLAN-a', title: '入力チェック', specIds: [], steps: [] };
  const tasks = ['氏名の検証', 'メールの検証'].map((title, i) => ({
    id: 'TASK-00000000-0000-4000-8000-00000000000' + i,
    title,
    planId: plan.id,
    specIds: [],
    dependsOn: [],
    status: 'pending',
    stepId: null,
  }));
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects.push({
      id: db.activeProjectId,
      name: '顧客管理サンプル',
      directory: repo,
      plans: [plan, { ...plan, id: 'PLAN-other' }],
      tasks,
      records: [plan, ...tasks],
      links: [],
    });
  });
  const { url } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(8000);
  const go = async (path) => {
    await page.goto(url.origin + path + url.hash);
    await page.locator('#app-nav[data-project-state=ready]').waitFor();
  };
  const taskId = tasks[1].id;
  const ids = { projectId: 'PROJECT-a', planId: plan.id, taskId };
  async function checkTask(index) {
    await page.waitForURL((target) => target.pathname === '/tasks');
    const selected = page.locator('#list button[aria-current=true]');
    await selected.waitFor();
    assert.ok(new URL(page.url()).hash === url.hash);
    assert.equal(await page.locator('#plan').inputValue(), plan.id);
    assert.equal(await selected.getAttribute('value'), tasks[index].id);
    assert.equal(await page.locator('#title').inputValue(), tasks[index].title);
  }
  return { page, go, ids, url, checkTask };
}

for (const width of [1366, 320]) {
  for (const id of ['settings-link', 'tasks-link', 'back'])
    test('本文リンクの破棄確認と選択 ' + id + width, async (t) => {
      const { page, go, ids, url, checkTask } = await fixture(t, width);
      const project = id === 'back';
      await go(project ? '/projects?view=manage' : '/review?view=impact');
      const field = page.locator(project ? '#editor [name=name]' : '#targets');
      if (!project) await page.locator('#task').selectOption(ids.taskId);
      await field.fill('note.txt');
      if (id === 'settings-link')
        await page.locator('.screen-links [data-screen=proposal]').press('Enter');
      const link = page.locator('#' + id);
      const before = page.url();
      let count = 0;
      page.on('dialog', (dialog) => (++count === 1 ? dialog.dismiss() : dialog.accept()));
      await link.click();
      assert.equal(count, 1);
      assert.ok(page.url() === before);
      assert.equal(await field.inputValue(), 'note.txt');
      if (!project) assert.equal(await page.locator('#task').inputValue(), ids.taskId);
      await link.click();
      assert.equal(count, 2);
      const after = new URL(page.url());
      assert.ok(after.hash === url.hash);
      assert.equal(
        after.pathname,
        project ? '/' : id === 'settings-link' ? '/inspection' : '/tasks',
      );
      if (!project)
        for (const [key, value] of Object.entries(ids))
          assert.equal(after.searchParams.get(key), value);
      if (id === 'tasks-link') await checkTask(1);
    });
  test('分析済みの対象で移動を妨げない ' + width, async (t) => {
    const { page, go, ids, checkTask } = await fixture(t, width);
    await go('/review?view=impact');
    await page.locator('#task').selectOption(ids.taskId);
    await page.locator('#targets').fill('note.txt');
    await page.locator('#analyze').click();
    await page.locator('#impact').filter({ hasText: '直接変更' }).waitFor();
    let prompts = 0;
    page.on('dialog', (dialog) => {
      prompts++;
      return dialog.dismiss();
    });
    await page.locator('#tasks-link').click();
    assert.equal(prompts, 0);
    await checkTask(1);
    assert.equal(new URL(page.url()).searchParams.get('taskId'), ids.taskId);
    assert.equal(new URL(page.url()).pathname, '/tasks');
  });
  test('テスト画面で未照合IDを引き継がない ' + width, async (t) => {
    const { page, go, ids, checkTask } = await fixture(t, width);
    for (const bad of [
      { planId: 'missing', taskId: 'missing' },
      { taskId: 'missing' },
      { planId: 'missing' },
      { planId: 'PLAN-other' },
      // タスクを指定していない無効な URL は、指定を外して使い続けられる。
      { planId: 'missing', taskId: undefined },
    ]) {
      const query = Object.entries({ ...ids, ...bad }).filter(([, value]) => value);
      const named = query.some(([key]) => key === 'taskId');
      await go('/testing?step=test&' + new URLSearchParams(query));
      await page.locator('#workspace:visible, #status:text-matches("リンク先")').waitFor();
      assert.equal(new URL(page.url()).pathname, '/testing');
      assert.ok(await page.locator('#workspace').isHidden());
      assert.match(await page.locator('#status').textContent(), /リンク先/);
      await page.locator('.screen-links [data-screen=record]').click();
      await page.waitForURL(
        (target) => target.pathname === '/testing' && target.searchParams.get('step') === 'record',
      );
      const tasksLink = page.locator('#app-footer a[href^="/tasks"]');
      if (named) {
        // 指定を黙って外さない。理由を残し、未照合の ID も渡さずに移動を止める。
        assert.ok(await page.locator('#workspace').isHidden());
        assert.match(await page.locator('#status').textContent(), /リンク先/);
        await tasksLink.click();
        const notice = page.locator('.move-notice').filter({ hasText: '移動していません' });
        await notice.waitFor();
        assert.equal(new URL(page.url()).pathname, '/testing');
        await notice.getByRole('button', { name: 'タスク一覧で選び直す' }).click();
      } else {
        for (const key of Object.keys(ids)) assert.ok(!new URL(page.url()).searchParams.has(key));
        await tasksLink.click();
      }
      // 読込中に離脱すると所属確認の完了後に遷移する。元画面の URL で判定しない。
      await checkTask(0);
      for (const key of Object.keys(ids)) assert.ok(!new URL(page.url()).searchParams.has(key));
    }
    await go('/testing?step=test&' + new URLSearchParams(ids));
    await page.locator('#workspace').waitFor();
    await page.locator('#app-footer a[href^="/tasks"]').click();
    await checkTask(1);
    for (const [key, value] of Object.entries(ids))
      assert.equal(new URL(page.url()).searchParams.get(key), value);
  });
}
