import { browserTest } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { setup, launch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

browserTest('同名タスクをボタン横のIDで区別し、キーで選択できる', async (t) => {
  const { repo } = setup(t);
  const plan = { id: 'PLAN-a', title: '登録', specIds: [], steps: [] };
  const ids = ['a', 'b'].map((suffix) => 'TASK-' + '1234567890'.repeat(5) + suffix);
  updateProjects(context(repo), (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects.push({
      id: db.activeProjectId,
      name: '試作',
      directory: repo,
      plans: [plan],
      records: [plan],
      links: [],
      tasks: ids.map((id) => ({
        id, planId: plan.id, title: '同名作業', specIds: [], dependsOn: [], status: 'pending',
      })),
    });
  });
  const { url } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url.origin + '/tasks' + url.hash);
  const buttons = page.locator('#list').getByRole('button', { name: '同名作業', exact: true });
  await buttons.last().waitFor();
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    for (const index of [1, 0]) {
      const button = buttons.nth(index);
      const detail = page.locator('#' + await button.getAttribute('aria-describedby'));
      assert.ok(await detail.isVisible());
      assert.ok((await detail.innerText()).includes(ids[index]));
      await button.press(index ? 'Space' : 'Enter');
      assert.equal(await button.getAttribute('aria-current'), 'true');
      assert.ok((await page.locator('#identity').textContent()).includes(ids[index]));
      assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
    }
  }
});

browserTest('生成したタスクと保存済みタスクから観点表設定と実装支援へ移動する', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const plan = { id: 'PLAN-a', title: '登録', specIds: [] };
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects.push({
      id: db.activeProjectId,
      name: '試作',
      directory: repo,
      checklists: [
        { id: 'CHECK-a', title: '入力の確認', purpose: 'review', items: [] },
        { id: 'CHECK-b', title: '保存の確認', purpose: 'test', items: [] },
        { id: 'CHECK-c', title: '権限の確認', purpose: 'security', items: [] },
      ],
      defaults: { checklistIds: { test: 'CHECK-b' } },
      plans: [{ ...plan, steps: [{ id: 'STEP-a', title: '入力検証', dependsOn: [] }] }],
      records: [plan],
      links: [],
    });
    db.projects[0].plans[0].steps[0].checklistIds = { security: 'CHECK-c' };
    db.projects.push({
      id: 'PROJECT-b',
      name: '別案件',
      directory: aux,
      plans: [{ ...plan, steps: [] }],
      records: [plan],
      links: [],
      tasks: [
        {
          id: 'TASK-b',
          planId: plan.id,
          title: '別作業',
          specIds: [],
          dependsOn: [],
          status: 'pending',
          checklistIds: { implementation: 'CHECK-d' },
        },
      ],
      checklists: [{ id: 'CHECK-d', title: '別案件の表', purpose: 'implementation', items: [] }],
    });
  });
  const { url } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(15000);
  const target = url.origin + '/tasks' + url.hash;
  const task = () => readProjects(c).projects[0].tasks[0].id;
  const endpoint = '**/api/inspection?projectId=PROJECT-a';
  await page.goto(target);
  await page.locator('#generate').click();
  const settings = page.getByRole('link', { name: '実装観点表を設定する' });
  await settings.waitFor();
  const list = page.locator('#checklists');
  assert.match(await list.textContent(), /実装：未設定/);
  assert.match(await list.textContent(), /レビュー：自動選択 ・ 入力の確認.*用途が一致/);
  assert.match(await list.textContent(), /権限の確認.*工程「入力検証」の既定/);
  assert.match(await list.textContent(), /保存の確認.*案件の既定/);
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  await settings.click();
  await page.waitForURL(
    url.origin + '/inspection?taskId=' + task() + '&purpose=implementation&projectId=PROJECT-a&view=tables' + url.hash,
  );
  await page.goto(target);
  await list.filter({ hasText: 'レビュー：自動選択 ・ 入力の確認' }).waitFor();
  await settings.waitFor();
  const delayed = Promise.withResolvers();
  await page.route(
    endpoint,
    async (route) => {
      delayed.resolve({ route, response: await route.fetch() });
    },
    { times: 1 },
  );
  await page.locator('#list button').first().click();
  const { route, response } = await delayed.promise;
  const picker = page.locator('#app-project');
  await picker.selectOption('PROJECT-b');
  await list.filter({ hasText: '実装：手動指定 ・ 別案件の表' }).waitFor();
  await route.fulfill({ response });
  await page.waitForLoadState('networkidle');
  assert.match(await list.textContent(), /別案件の表.*タスクの手動指定/);
  assert.doesNotMatch(await list.textContent(), /入力の確認|権限の確認|保存の確認/);
  await picker.selectOption('PROJECT-a');
  await settings.waitFor();
  await page.locator('#implement').click();
  await page.waitForURL(url.origin + '/review?view=impact&projectId=PROJECT-a&planId=PLAN-a&taskId=' + task() + url.hash);
});

browserTest('2件目のタスクと手動指定の実装観点表を設定画面と実装支援へ引き継ぐ', async (t) => {
  const { repo } = setup(t);
  const c = context(repo);
  const projectId = 'PROJECT-a';
  const plan = { id: 'PLAN-a', title: '登録', specIds: [] };
  const steps = [
    { id: 'STEP-a', title: '入力', dependsOn: [] },
    { id: 'STEP-b', title: '保存', dependsOn: [] },
  ];
  const checklists = ['入力の検証', '保存の検証'].map((title, index) => ({
    id: index ? 'CHECK-b' : 'CHECK-a',
    title,
    purpose: 'implementation',
    items: [{ id: 'ITEM-' + index, text: title }],
  }));
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
    db.projects.push({
      id: projectId,
      name: '試作',
      directory: repo,
      plans: [{ ...plan, steps }],
      checklists,
      records: [plan, ...checklists],
      links: [],
    });
  });
  const { url, request } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const target = url.origin + '/tasks' + url.hash;
  await page.goto(target);
  await page.locator('#generate').click();
  const second = page.locator('#list button').nth(1);
  await second.waitFor();
  const tasks = readProjects(c).projects[0].tasks;
  assert.deepEqual(
    tasks.map((task) => task.stepId),
    ['STEP-a', 'STEP-b'],
  );
  const taskId = tasks[1].id;
  const purpose = 'implementation';
  const assigned = await request('/api/inspection', {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, action: 'assign', taskId, purpose, checklistId: 'CHECK-b' }),
  });
  assert.equal(assigned.status, 200);
  const reason = 'タスクの手動指定を使用します。';
  async function follow(link, path) {
    await second.click();
    await page.locator('#checklists').filter({ hasText: '実装：手動指定 ・ 保存の検証' }).waitFor();
    assert.ok((await page.locator('#checklists').innerText()).includes(reason));
    const expected = url.origin + path + url.hash;
    assert.ok((await link.getAttribute('href')) === path + url.hash);
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().isNavigationRequest() && r.frame() === page.mainFrame(),
      ),
      link.click(),
    ]);
    assert.equal(response.status(), 200);
    await page.waitForURL(expected);
    await page.locator('#task option').nth(1).waitFor({ state: 'attached' });
    assert.equal(await page.locator('#task').inputValue(), taskId);
  }
  await follow(
    page.getByRole('link', { name: '実装観点表を見直す' }),
    '/inspection?' + new URLSearchParams({ taskId, purpose, projectId, view: 'tables' }),
  );
  assert.equal(await page.locator('#target').inputValue(), taskId);
  assert.equal(await page.locator('#purpose').inputValue(), purpose);
  assert.equal(await page.locator('#table').inputValue(), 'CHECK-b');
  assert.match(await page.locator('#table option:checked').textContent(), /保存の検証/);
  const resolution = await page.locator('#resolution').innerText();
  assert.ok(resolution.includes('保存の検証') && resolution.includes(reason));

  await page.goto(target);
  await follow(page.locator('#implement'), '/review?' + new URLSearchParams({ view:'impact', projectId, planId:plan.id, taskId }));
  assert.equal(await page.locator('#checklist').inputValue(), 'CHECK-b');
  assert.equal(await page.locator('#checklist option:checked').textContent(), '保存の検証');
  assert.ok((await page.locator('#checklist-note').innerText()).includes(reason));
});

browserTest('計画から生成し、循環を修正して中断・再開し、進捗を保存する', async (t) => {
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
  await page.locator('#app-nav a[aria-current="page"]').filter({ hasText: 'タスク' }).waitFor({state:'attached'});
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
  await page.locator('#dependency-box > summary').click();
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
  const picker = page.locator('#app-project');
  const nav = page.locator('#app-nav');
  let writes = 0;
  page.on('request', (req) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/tasks') writes++;
  });
  const projectRoute = '**/api/projects';
  for (const failRead of [false, true]) {
    const release = Promise.withResolvers();
    await page.route(projectRoute, async (route) => {
      if (route.request().method() === 'POST') {
        await release.promise;
        return route.abort('failed');
      }
      return failRead ? route.abort('failed') : route.continue();
    });
    await Promise.all([
      page.waitForRequest(
        (req) => req.method() === 'POST' && new URL(req.url()).pathname === '/api/projects',
      ),
      picker.selectOption('PROJECT-b'),
    ]);
    assert.equal(await nav.getAttribute('data-project-state'), 'switching');
    assert.ok(await at('workspace').isHidden());
    await at('edit').evaluate((form) => form.requestSubmit());
    release.resolve();
    if (failRead) {
      await page.locator('#app-nav[data-project-state=error]').waitFor();
      assert.ok(await at('workspace').isHidden());
      await at('generate').evaluate((button) => button.click());
    } else {
      await wait('list', '検証');
      assert.equal(await picker.inputValue(), 'PROJECT-a');
    }
    await page.unroute(projectRoute);
  }
  await page.reload();
  await wait('list', '検証');
  assert.equal(writes, 0);
  await page.locator('#app-project').selectOption('PROJECT-b');
  await wait('message', '実装計画がありません');
  assert.equal(await at('project').innerText(), '別作業');
  assert.ok(await at('workspace').isHidden());
});

browserTest('作成応答の喪失時は一覧を確認するまで再送しない', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const projectId = 'PROJECT-a',
    planId = 'PLAN-b';
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
    db.projects.push({id:'PROJECT-other',name:'別案件',directory:aux,records:[],links:[]});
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
  const picker = page.locator('#app-project');
  await picker.selectOption('PROJECT-other');
  assert.equal(await picker.inputValue(), projectId);
  assert.equal(readProjects(c).activeProjectId, projectId);
  await page.locator('.directions .move[data-step=impact]').press('Enter');
  assert.ok(new URL(page.url()).pathname === '/tasks');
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

browserTest('切替応答喪失・別タブ切替・復帰時に古い対象の操作を止めて再同期する', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  updateProjects(c, (db) => {
    db.activeProjectId = 'A';
    for (const [id, directory] of [
      ['A', repo],
      ['B', aux],
    ]) {
      const plan = { id: 'PLAN-' + id, title: '計画' + id, specIds: [] };
      db.projects.push({
        id,
        directory,
        name: '対象' + id,
        plans: [{ ...plan, steps: [] }],
        records: [plan],
        links: [],
      });
    }
  });
  const { url, request } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const contextPages = await browser.newContext();
  contextPages.setDefaultTimeout(10000);
  let writes = 0;
  contextPages.on('request', (req) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/tasks') writes++;
  });
  const target = url.origin + '/tasks' + url.hash;
  const page = await contextPages.newPage();
  async function ready(tab, id) {
    await tab.waitForFunction((expected) => {
      const get = (key) => globalThis.document.getElementById(key);
      return (
        get('app-nav').dataset.activeProjectId === expected &&
        get('project').textContent === '対象' + expected &&
        get('plan').value === 'PLAN-' + expected &&
        !get('workspace').hidden &&
        !get('workspace').inert
      );
    }, id);
  }
  await page.goto(target);
  await ready(page, 'A');
  await page.locator('#title').fill('下書き');
  const stale = Promise.withResolvers();
  await page.route(
    '**/api/tasks?*',
    async (route) => {
      const response = await route.fetch();
      stale.resolve({ route, response });
    },
    { times: 1 },
  );
  await page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
  const { route, response } = await stale.promise;
  assert.ok(await page.locator('#workspace').isHidden());
  await page.locator('#edit').evaluate((form) => form.requestSubmit());
  await page.evaluate(() => globalThis.document.dispatchEvent(new Event('ach:project-resync')));
  await ready(page, 'A');
  await route.fulfill({ response, json: { ...(await response.json()), total: 99 } });
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)),
      ),
  );
  assert.doesNotMatch(await page.locator('#summary').innerText(), /99/);
  assert.equal(await page.locator('#title').inputValue(), '下書き');

  await page.route('**/api/projects', async (intercepted) => {
    if (intercepted.request().method() !== 'POST') return intercepted.continue();
    const saved = await intercepted.fetch();
    assert.ok(saved.ok());
    await intercepted.abort();
  });
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#app-project').selectOption('B');
  await ready(page, 'B');
  await page.unroute('**/api/projects');
  assert.equal(await page.locator('#title').inputValue(), '');
  const other = await contextPages.newPage();
  await other.goto(target);
  await ready(other, 'B');
  await other.locator('#app-project').selectOption('A');
  await ready(other, 'A');
  await ready(page, 'A');
  await other.close();
  await page.bringToFront();
  await ready(page, 'A');
  const changed = await request('/api/projects', {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'switch', id: 'B' }),
  });
  assert.ok(changed.ok);
  await page.evaluate(() =>
    globalThis.dispatchEvent(new globalThis.PageTransitionEvent('pageshow', { persisted: true })),
  );
  await ready(page, 'B');
  assert.equal(writes, 0);
  for (const id of ['A', 'B']) {
    const saved = await request('/api/tasks?projectId=' + id + '&planId=PLAN-' + id);
    assert.equal((await saved.json()).total, 0);
  }
});
