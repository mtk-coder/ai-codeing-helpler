import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage, taskRecords } from '../helpers/review-browser.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { git } from '../helpers/review.mjs';

// 初期添付の本文検査だけは読取専用の POST。preview・send や他資料の取得も禁止する。
function watchWrites(page, origin, tasks) {
  const writes = [];
  page.on('request', (req) => {
    if (req.method() === 'GET') return;
    if (req.method() === 'POST' && req.url() === origin + '/api/ai-rules/instructions?consult') {
      const body = req.postDataJSON();
      if (
        body?.action === 'inspect' &&
        body.projectId === 'PROJECT-a' &&
        tasks.some((task) => task.id === body.taskId) &&
        Number.isSafeInteger(body.selectionRevision) &&
        Number.isSafeInteger(body.toolRevision) &&
        Array.isArray(body.sourceIds) &&
        body.sourceIds.length === 1 &&
        body.sourceIds[0] === body.taskId &&
        Array.isArray(body.targetPaths) &&
        body.targetPaths.length === 0 &&
        Object.keys(body).length === 7
      )
        return;
    }
    writes.push(req.method() + ' ' + new URL(req.url()).pathname);
  });
  return writes;
}

test('工程の直接移動と前後移動でタスク・入力・実進捗を維持する', async (t) => {
  const { repo, registry: c, launch } = reviewWorkspace(t);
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
      ...taskRecords(tasks, [plan]),
    });
  });
  const { url } = await launch();
  const page = await reviewPage(t);
  page.setDefaultTimeout(10000);
  const nav = page.locator('#app-nav');
  const step = (key) => nav.locator('.track [data-step="' + key + '"]');
  const current = async (key) => {
    // 画面一覧の取得前は基本導線だけの暫定メニューになる。全工程を含むメニューの現在地を待つ。
    await nav
      .locator('.track:has([data-step=results]) [aria-current=page][data-step="' + key + '"]')
      .waitFor({ state: 'attached' });
    assert.equal(await nav.locator('.here').count(), 1);
    assert.equal(await nav.locator('.stage').count(), 3);
    assert.equal(await nav.locator('.track a[data-step]').count(), 7);
    assert.ok(new URL(page.url()).hash === url.hash);
    assert.ok(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth));
  };
  const writes = watchWrites(page, url.origin, tasks);
  await page.goto(url.origin + '/tasks' + url.hash);
  await current('tasks');
  await page.locator('#list button').filter({ hasText: 'メールの検証' }).press('Enter');
  await page.locator('#title').fill('変更途中');
  page.once('dialog', (dialog) => dialog.dismiss());
  await step('impact').press('Enter');
  assert.equal(await page.locator('#title').inputValue(), '変更途中');
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('.directions .move[data-step=impact]').press('Enter');
  await current('impact');
  await page.locator('#scope').waitFor();
  assert.equal(await page.locator('#task').inputValue(), tasks[1].id);
  const impactUrl = page.url();
  await page.locator('.directions .move[data-step=tasks]').press('Enter');
  await current('tasks');
  const query = new URL(page.url()).searchParams;
  assert.equal(query.get('projectId'), 'PROJECT-a');
  assert.equal(query.get('planId'), plan.id);
  assert.equal(query.get('taskId'), tasks[1].id);
  await page.goto(impactUrl);
  await current('impact');
  await page.locator('#scope').waitFor();
  await nav.getByRole('button', { name: '2 実装', exact: true }).click();
  await step('chat').press('Enter');
  await current('chat');
  assert.equal(await page.locator(':focus').getAttribute('id'), 'request');
  await page.locator('#request').fill('下書きを保持');
  await nav.getByRole('button', { name: '1 設計', exact: true }).click();
  await step('impact').press('Enter');
  await current('impact');
  await page.goBack();
  await current('chat');
  page.once('dialog', (dialog) => dialog.dismiss());
  await nav.getByRole('button', { name: '3 テスト', exact: true }).click();
  await step('test').click();
  await nav.getByRole('button', { name: '3 テスト', exact: true }).click();
  assert.equal(await page.locator('#request').inputValue(), '下書きを保持');
  await page.setViewportSize({ width: 320, height: 780 });
  await nav.locator('.menu-toggle').click();
  const toggle = nav.getByRole('button', { name: '3 テスト', exact: true });
  assert.ok(await step('test').isHidden());
  await toggle.press('Space');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Tab');
  assert.ok(await step('test').evaluate((el) => el === el.ownerDocument.activeElement));
  await toggle.press('Enter');
  assert.ok(await step('test').isHidden());
  await toggle.press('Enter');
  page.once('dialog', (dialog) => dialog.accept());
  await step('test').press('Enter');
  await current('test');
  await page.locator('.directions .move[data-step=record]').press('Enter');
  await current('record');
  await nav.locator('.menu-toggle').click();
  await step('results').press('Enter');
  await current('results');
  await page.locator('.directions .move[data-step=record]').press('Enter');
  await current('record');
  await nav.locator('.menu-toggle').click();
  await step('results').press('Enter');
  await page.locator('.directions .move[data-step=chat]').press('Enter');
  await current('chat');
  await page.locator('#request').waitFor();
  assert.equal(await page.locator('#task').inputValue(), tasks[1].id);
  await nav.locator('.skip').press('Enter');
  assert.equal(await page.locator(':focus').getAttribute('id'), 'request');
  await page.goto(url.origin + '/testing?step=results' + url.hash);
  await current('results');
  for (const legacy of ['request', 'choose', 'approve']) {
    const target = new URL(impactUrl);
    target.searchParams.set('step', legacy);
    await page.goto(target.href);
    await current('chat');
    await page.locator('#history').waitFor();
    assert.equal(await page.locator('#task').inputValue(), tasks[1].id);
    assert.ok(await page.locator('#request').isVisible());
    assert.ok(await page.locator('#analyze').isHidden());
    assert.equal(await nav.locator('.track .here a[data-step]').count(), 1);
    assert.ok(await page.locator('.directions .move[data-step=impact]').isVisible());
    assert.ok(await page.locator('.directions .move[data-step=test]').isVisible());
  }
  await page.goto(url.origin + '/implementation-chat?step=choose&taskId=missing' + url.hash);
  await current('chat');
  await page.locator('#status').filter({ hasText: '見つかりません' }).waitFor();
  assert.equal(await page.locator('#task').inputValue(), '');
  await page.locator('#task').selectOption(tasks[1].id);
  await page.locator('#history').waitFor();
  await page.reload();
  await page.locator('#history').waitFor();
  assert.equal(await page.locator('#task').inputValue(), tasks[1].id);
  assert.deepEqual(writes, []);
  assert.deepEqual(readProjects(c).projects[0].tasks, tasks);
});

for (const width of [1366, 320])
  test('計画Bの作業中タスクに戻り、未保存の案件・タスクを保護する ' + width, async (t) => {
    const { repo, aux, registry: c, launch } = reviewWorkspace(t);
    const plans = ['A', 'B'].map((letter) => ({
      id: 'PLAN-' + letter,
      title: letter,
      specIds: [],
      steps: [],
    }));
    const tasks = ['A先頭', 'B完了', 'B作業中'].map((title, index) => ({
      id: 'TASK-00000000-0000-4000-8000-00000000000' + index,
      title,
      planId: plans[index ? 1 : 0].id,
      specIds: [],
      dependsOn: [],
      stepId: null,
      status: ['pending', 'done', 'in_progress'][index],
    }));
    updateProjects(c, (db) => {
      db.activeProjectId = 'PROJECT-a';
      db.projects.push(
        {
          id: db.activeProjectId,
          name: '案件甲',
          directory: repo,
          ...taskRecords(tasks, plans),
        },
        {
          id: 'PROJECT-b',
          name: '案件乙',
          directory: aux,
          ...taskRecords([], [plans[0]]),
        },
      );
    });
    const { url } = await launch();
    const page = await reviewPage(t, { viewport: { width, height: 820 } });
    page.setDefaultTimeout(15000);
    const writes = watchWrites(page, url.origin, tasks);
    const nav = page.locator('#app-nav');
    const picker = nav.locator('#app-project');
    const go = async (path) => page.goto(url.origin + path + url.hash);
    const step = async (key) => {
      // 画面一覧の取得でメニューが作り直されると、開いた段階が閉じる。完成してから操作する。
      await nav.locator('a[href^="/settings"]').first().waitFor({ state: 'attached' });
      if (width <= 960) await nav.locator('.menu-toggle').click();
      const link = nav.locator('.track [data-step=' + key + ']');
      if (await link.isHidden()) await link.locator('..').locator('.expand').press('Enter');
      await link.press('Enter');
    };
    const gitState = () => [
      git(repo, 'rev-parse', 'HEAD'),
      git(repo, 'write-tree'),
      git(repo, 'diff'),
    ];
    const before = gitState();
    const plan = '/tasks?projectId=PROJECT-a&planId=PLAN-B';
    const full = plan + '&taskId=' + tasks[2].id;
    const restored = async () => {
      await page
        .locator('#list button[aria-current=true]')
        .filter({ hasText: 'B作業中' })
        .waitFor();
      assert.equal(await page.locator('#plan').inputValue(), 'PLAN-B');
      assert.equal(await page.locator('#status').inputValue(), 'in_progress');
      const target = new URL(page.url());
      target.searchParams.delete('view');
      assert.equal(target.pathname + target.search, full);
      assert.ok(target.hash === url.hash);
    };
    await go(plan);
    await page.locator('#list button').filter({ hasText: 'B作業中' }).press('Enter');
    await page.locator('.directions .move[data-step=impact]').press('Enter');
    await page.locator('#scope').waitFor();
    assert.equal(await page.locator('#task').inputValue(), tasks[2].id);
    await page.locator('.directions .move[data-step=tasks]').press('Enter');
    await restored();
    await step('test');
    await page
      .locator('#app-nav[data-project-state=ready] .track [aria-current=page][data-step=test]')
      .waitFor({ state: 'attached' });
    await step('results');
    await page.locator('.directions .move[data-step=chat]').press('Enter');
    await page.locator('#request').waitFor();
    assert.equal(await page.locator('#task').inputValue(), tasks[2].id);
    await step('tasks');
    await restored();
    await page.getByRole('tab', { name: '完了 1件' }).click();
    await page.locator('#list button').filter({ hasText: 'B完了' }).click();
    await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
    await page.locator('#workspace:not([inert]) #title').waitFor();
    assert.equal(await page.locator('#title').inputValue(), 'B完了');
    assert.deepEqual(writes, []);
    assert.deepEqual(gitState(), before);
    assert.deepEqual(readProjects(c).projects[0].tasks, tasks);
    for (const path of [full.replace('PROJECT-a', 'PROJECT-b'), full.replace('PLAN-B', 'PLAN-A')]) {
      const response = await go(path);
      assert.equal(response.status(), 200);
      await page.locator('#message.error').waitFor();
      assert.ok(await page.locator('#workspace').isHidden());
    }
    const cancelSwitch = async (field) => {
      const n = writes.length;
      let dialogs = 0;
      const dismiss = (dialog) => {
        dialogs++;
        return dialog.dismiss();
      };
      page.on('dialog', dismiss);
      await picker.selectOption('PROJECT-b');
      page.off('dialog', dismiss);
      assert.equal(dialogs, 1);
      assert.equal(writes.length, n);
      assert.equal(await picker.inputValue(), 'PROJECT-a');
      assert.equal(await field.inputValue(), '未保存');
      assert.equal(readProjects(c).activeProjectId, 'PROJECT-a');
    };
    for (const [path, selector, endpoint] of [
      [full, '#title', '**/api/tasks'],
      ['/projects', '#editor [name=name]', '**/api/projects?*'],
    ]) {
      await go(path);
      const field = page.locator(selector);
      await field.fill('未保存');
      await cancelSwitch(field);
      await page.route(
        endpoint,
        (route) => route.fulfill({ status: 409, json: { error: '保存失敗' } }),
        { times: 1 },
      );
      await page.locator('#save').click();
      await page.locator('#message').filter({ hasText: '保存失敗' }).waitFor();
      await cancelSwitch(field);
      await page.locator('#save').click();
      await page.locator('#message').filter({ hasText: '保存しました' }).waitFor();
      if (path === full) {
        await picker.selectOption('PROJECT-b');
        await page.locator('#project').filter({ hasText: '案件乙' }).waitFor();
        assert.equal(new URL(page.url()).search, '');
        assert.ok(new URL(page.url()).hash === url.hash);
        await picker.selectOption('PROJECT-a');
        await page.locator('#project').filter({ hasText: '案件甲' }).waitFor();
      } else {
        await step('tasks');
        await page.locator('#plan').waitFor();
        assert.equal(new URL(page.url()).pathname, '/tasks');
      }
    }
  });
