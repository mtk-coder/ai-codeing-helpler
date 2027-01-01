import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage } from '../helpers/review-browser.mjs';
import { excel } from '../helpers/workbook.mjs';

test('初期設定のMarkdownと個別画面のExcelから登録。再送・導線・編集・旧指示・案件切替', async (t) => {
  const { repo, aux, launch } = reviewWorkspace(t);
  const { url, request } = await launch();
  const post = async (path, data) => {
    const r = await request('/api/' + path, data);
    assert.equal(r.status, 200);
    return r.json();
  };
  const { activeProjectId: projectId } = await post('projects', {
    action: 'create',
    name: '合成',
    directory: repo,
  });
  const catalog = async () => (await request('/api/design?projectId=' + projectId)).json();
  const page = await reviewPage(t, { viewport: { width: 390, height: 800 } });
  page.setDefaultTimeout(8000);
  const go = (path) => page.goto(url.origin + path + url.hash);
  const at = (selector) => page.locator(selector);
  const operationIds = new Set();
  const planIds = [];
  const taskIds = new Set();
  const book = await excel({ 'xl/sharedStrings.xml': '<sst><si><t>入力検証</t></si></sst>' });
  for (const initial of [true, false]) {
    await go(initial ? '/projects' : '/design');
    const area = at(initial ? '#setup [data-kind=spec]' : '#editor');
    if (initial) await area.locator(':scope > summary').click();
    else await at('#add').click();
    const name = initial ? '一覧.md' : '一覧.xlsx';
    await area.locator('input[type=file]').setInputFiles({
      name,
      mimeType: 'application/octet-stream',
      buffer: initial ? Buffer.from('# 受付\n- 保存する') : book,
    });
    await area.getByText('原本を添付', { exact: true }).click();
    await area
      .locator('fieldset > details > div > div')
      .filter({ hasText: name })
      .getByText('プレビュー', { exact: true })
      .last()
      .click();
    if (!initial) await area.getByLabel('表示・取込シート').selectOption({ label: '明細' });
    page.once('dialog', (dialog) => dialog.accept());
    await area.getByText('下書きに取り込む', { exact: true }).click();
    await area.locator('fieldset:enabled').first().waitFor();
    assert.match(
      await area.locator('textarea').first().inputValue(),
      initial ? /保存する/ : /入力検証/,
    );
    assert.equal((await catalog()).plans.length, planIds.length);
    await (initial ? area.getByLabel('タイトル（必須）') : at('#title')).fill('同名');
    let replies;
    await page.route(
      '**/api/design?expectedProjectId=*',
      async (route) => {
        operationIds.add(route.request().headers()['x-registration-id']);
        const pair = await Promise.all([route.fetch(), route.fetch()]);
        const retry = await route.fetch();
        replies = await Promise.all([...pair, retry].map((r) => r.json()));
        await route.fulfill({ response: pair[replies[0].taskGeneration?.count ? 0 : 1] });
      },
      { times: 1 },
    );
    await (initial ? area.getByText('仕様書を作成', { exact: true }) : at('#save')).click();
    const link = (initial ? area : at('#status')).getByRole('link', { name: 'タスク一覧を開く' });
    await link.waitFor();
    assert.equal(new Set(replies.map((r) => r.id)).size, 1);
    assert.deepEqual(replies.map((r) => r.taskGeneration.count).sort(), [0, 0, 1]);
    const saved = await catalog();
    assert.equal(saved.documents.length, planIds.length + 1);
    assert.equal(saved.plans.length, planIds.length + 1);
    const planId = saved.plans.at(-1).id;
    planIds.push(planId);
    assert.ok(replies.every((r) => r.taskGeneration.planIds[0] === planId));
    if (initial) {
      // 正本は保存済みでも、案件の既定資料への追加はまだ未保存。
      const before = page.url();
      let warned = false;
      page.once('dialog', dialog => {
        warned = true;
        return dialog.dismiss();
      });
      await link.click();
      assert.ok(warned && page.url() === before);
      page.once('dialog', dialog => dialog.accept());
    }
    const loaded = page.waitForResponse(
      (r) => r.request().isNavigationRequest() && new URL(r.url()).pathname === '/tasks',
    );
    await link.click();
    assert.equal((await loaded).status(), 200);
    await at('#list button').waitFor();
    assert.equal(await at('#plan').inputValue(), planId);
    taskIds.add(await at('#list button').getAttribute('value'));
    assert.match(await at('#title').inputValue(), initial ? /保存する/ : /要確認.*入力検証/);
  }
  assert.equal(operationIds.size, 2);
  assert.ok(!operationIds.has(undefined));
  assert.equal(taskIds.size, 2);
  const target = page.url();
  await at('#title').fill('改名');
  await at('#description').fill('作業を修正');
  await at('#save').click();
  await at('#message')
    .getByText(/保存しました/)
    .waitFor();
  await page.reload();
  await at('#list button').waitFor();
  assert.equal(await at('#description').inputValue(), '作業を修正');
  await go('/design');
  await at('#list button').last().click();
  await at('#title').fill('改訂版');
  await at('#content').fill('改訂した本文');
  await at('#save').click();
  await at('#status')
    .getByText(/1件作成/)
    .waitFor();
  await go('/inspection');
  await at('#title').fill('入力の観点');
  await at('#items textarea').fill('保存の検証');
  await at('#editor .primary').click();
  await at('#message a').last().click();
  await at('#checklists')
    .getByText(/入力の観点/)
    .first()
    .waitFor();
  await go('/ai-rules.html');
  await at('#title').fill('入力規約');
  await at('#text').fill('値を確認');
  await at('#save').click();
  await at('#status a').last().click();
  await at('#rules')
    .getByText(/入力規約/)
    .waitFor();
  assert.equal(await at('#title').inputValue(), '改名');
  assert.equal(await at('#description').inputValue(), '作業を修正');
  assert.match(await at('#origin').textContent(), /仕様が改訂/);
  assert.equal(await at('#list button').count(), 2);
  assert.match(await at('#list button').last().textContent(), /要確認：改訂した本文/);
  const taskId = await at('#list button').first().getAttribute('value');
  assert.ok(taskIds.has(taskId));
  await post('ai-rules', {
    projectId,
    action: 'create',
    kind: 'TEMPLATE',
    title: '確認',
    text: '確認する',
  });
  await go('/ai-rules.html');
  await at('#task').selectOption(taskId);
  await at('#ai').selectOption('Claude');
  await at('#rules input').check();
  await at('#request').fill('照合');
  await at('#allowed').fill('src/');
  await at('#generate').click();
  await at('#feedback')
    .getByText(/作成しました/)
    .waitFor();
  assert.match(await at('#preview').inputValue(), /改名[\s\S]+作業を修正/);
  await post('tasks', {
    projectId,
    planId: planIds[1],
    action: 'update',
    taskId,
    description: '再修正',
  });
  await at('#record').click();
  await at('#notice')
    .getByText(/再確認/)
    .waitFor();
  await post('projects', { action: 'create', name: '他の案件', directory: aux });
  await page.goto(target);
  await at('#message')
    .getByText(/一致しません/)
    .waitFor();
  assert.ok(await at('#workspace').isHidden());
});

test('完了済み要件の差替・再保存後も新しい未着手と旧タスクの完了履歴を表示する', async (t) => {
  const { repo, launch } = reviewWorkspace(t);
  const { url, request } = await launch();
  const response = await request('/api/projects', { action: 'create', name: '差替の検証', directory: repo });
  assert.equal(response.status, 200);
  const { activeProjectId: projectId } = await response.json();
  const page = await reviewPage(t);
  page.setDefaultTimeout(15000);
  const at = (selector) => page.locator(selector);
  const design = () => page.goto(url.origin + '/design' + url.hash);
  const save = async (count) => {
    await at('#save').click();
    await at('#status')
      .filter({ hasText: '未着手タスクを' + count + '件作成' })
      .waitFor();
    await at('#status a').click();
    await at('#list button:visible').first().waitFor();
  };
  await design();
  await at('#title').fill('受付');
  await at('#content').fill('請求書を印刷する');
  await save(1);
  const planId = await at('#plan').inputValue();
  const list = async () =>
    (await request('/api/tasks?' + new URLSearchParams({ projectId, planId }))).json();
  await at('#title').fill('請求書の出力');
  await at('#description').fill('担当者が確認済み');
  await at('#status').selectOption('done');
  await at('#save').click();
  await at('#summary').filter({ hasText: '完了 1 / 1 件（100%）' }).waitFor();
  const [old] = (await list()).tasks;
  let invitation;
  for (const count of [1, 0]) {
    await design();
    await at('#content').fill('ユーザーを招待する');
    await save(count);
    await page.reload();
    await at('#summary').filter({ hasText: '完了 1 / 2 件（50%）' }).waitFor();
    assert.equal(await at('#plan').inputValue(), planId);
    const buttons = at('#list button');
    assert.equal(await buttons.count(), 2);
    assert.equal(await buttons.first().getAttribute('value'), old.id);
    // 最初は未着手側を開く。完了履歴は「完了」タブに残る。
    await page.getByRole('tab', { name: '完了 1件' }).click();
    await buttons.first().click();
    assert.equal(await at('#title').inputValue(), '請求書の出力');
    assert.equal(await at('#description').inputValue(), '担当者が確認済み');
    assert.equal(await at('#status').inputValue(), 'done');
    assert.match(await at('#origin').textContent(), /請求書を印刷する/);
    await page.getByRole('tab', { name: '未着手・作業中・承認待ち 1件' }).click();
    await buttons.last().click();
    assert.equal(await at('#status').inputValue(), 'pending');
    assert.equal(await at('#title').inputValue(), '要確認：ユーザーを招待する');
    assert.equal(await at('#description').inputValue(), 'ユーザーを招待する');
    const source = await at('#origin').textContent();
    assert.ok(source.includes(old.specIds[0]));
    assert.match(source, /1行目：ユーザーを招待する/);
    const { tasks } = await list();
    invitation ??= tasks[1];
    assert.deepEqual(tasks, [old, invitation]);
  }
});
