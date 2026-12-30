import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { context } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { chromium } from 'playwright';
import { git, setup, launch } from '../helpers/review.mjs';

test('共通ナビで切替・再読込・画面遷移を行い、認証情報を外に出さない', async (t) => {
  const { repo, aux } = setup(t);
  const { url, request } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 750 } });
  page.setDefaultTimeout(7000);
  await page.addInitScript(() => {
    globalThis.states = [];
    globalThis.document.addEventListener('ach:project-state', ({ target }) => {
      if (target.id === 'app-nav')
        globalThis.states.push([target.dataset.projectState, target.dataset.activeProjectId]);
    });
    const fetch = globalThis.fetch;
    globalThis.fetch = (path, options) => {
      if (
        path === '/api/projects' &&
        options?.method === 'POST' &&
        JSON.parse(options.body).action === 'switch'
      ) {
        globalThis.states.push([
          'POST',
          globalThis.document.getElementById('app-nav').dataset.projectState,
        ]);
      }
      return fetch(path, options);
    };
  });
  const states = () => page.evaluate(() => globalThis.states);
  const token = url.hash.slice(1);
  let exposed = false;
  page.on('console', (msg) => {
    if (msg.text().includes(token)) exposed = true;
  });
  page.on('request', (req) => {
    const target = new URL(req.url());
    if (
      target.origin !== url.origin ||
      target.search.includes(token) ||
      target.pathname.includes(token) ||
      req.postData()?.includes(token) ||
      req.headers().referer?.includes(token)
    )
      exposed = true;
  });
  const nav = page.locator('#app-nav');
  const picker = nav.getByRole('combobox');
  await page.goto(url.origin + '/projects' + url.hash);
  await nav.getByText(/登録または選択/).waitFor();
  assert.ok(await picker.isDisabled());
  assert.deepEqual(await states(), [
    ['loading', ''],
    ['ready', ''],
  ]);
  await page.locator('#app-footer a[href^="/settings"]').waitFor();
  assert.equal(await nav.locator('[aria-current=page]').getAttribute('data-step'), 'setup');
  const paths = await (await request('/api/pages')).json();
  const links = await nav.locator('a').evaluateAll((items) => items.map((a) => a.pathname));
  const managed = ['/github', '/ai-settings', '/knowledge', '/settings'];
  assert.deepEqual(
    [...new Set(links)].sort(),
    paths.filter((path) => !managed.includes(path)).sort(),
  );
  for (const [name, path] of [
    ['青', repo],
    ['緑', aux],
  ]) {
    await page.locator('#add').click();
    await page.getByLabel('プロジェクト名').fill(name);
    await page.getByLabel('ディレクトリの絶対パス').fill(path);
    await page.locator('#save').click();
    await page.getByRole('button', { name, exact: true }).waitFor();
    assert.equal(await picker.inputValue(), await page.locator('#identity').textContent());
  }
  await page.locator('#add').click();
  await page.locator('#cancel').click();
  assert.equal(await page.getByLabel('プロジェクト名').inputValue(), '緑');
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  const selected = await picker.inputValue();
  const held = Promise.withResolvers();
  await page.route(
    '**/api/projects',
    (route) => {
      held.resolve(route);
    },
    { times: 1 },
  );
  await picker.press('ArrowUp');
  const post = await held.promise;
  assert.deepEqual((await states()).slice(-2), [
    ['switching', ''],
    ['POST', 'switching'],
  ]);
  assert.equal(await nav.getAttribute('data-active-project-id'), '');
  assert.ok(await picker.isDisabled());
  await post.fulfill({ status: 409, json: { error: '競合' } });
  await nav.getByText(/切り替えに失敗/).waitFor();
  assert.equal(await picker.inputValue(), await page.locator('#identity').textContent());
  assert.deepEqual((await states()).slice(-3), [
    ['error', ''],
    ['loading', ''],
    ['ready', selected],
  ]);
  await page.route('**/api/projects', (route) => route.abort(), { times: 2 });
  await picker.press('ArrowUp');
  await nav.getByText(/取得できません/).waitFor();
  assert.deepEqual((await states()).slice(-3), [
    ['error', ''],
    ['loading', ''],
    ['error', ''],
  ]);
  assert.ok(await picker.isDisabled());
  await page.reload();
  await page.locator('#app-nav[data-project-state=ready]').waitFor();
  await Promise.all([page.waitForEvent('load'), picker.press('ArrowUp')]);
  await page.locator('#list button[aria-current=true]').waitFor();
  assert.equal(await page.getByLabel('プロジェクト名').inputValue(), '青');
  assert.deepEqual(await states(), [
    ['loading', ''],
    ['ready', await picker.inputValue()],
  ]);
  assert.equal(
    await picker.inputValue(),
    (await (await request('/api/projects')).json()).activeProjectId,
  );
  assert.ok(
    await page.evaluate(
      () => globalThis.localStorage.length === 0 && globalThis.sessionStorage.length === 0,
    ),
  );
  await page.locator('#app-footer a[href^="/settings"]').press('Enter');
  await page.locator('#app-settings a[href][data-page="/knowledge"]').press('Enter');
  await page.waitForURL((target) => target.pathname === '/knowledge');
  assert.equal(new URL(page.url()).pathname, '/knowledge');
  assert.ok(new URL(page.url()).hash === url.hash);
  assert.equal(exposed, false);
  // 遷移元のナレッジ画面も作業対象を再照合するため、新しい文書内だけで遮断する。
  const outage = await page.addInitScript(() => {
    if (globalThis.location.pathname !== '/projects') return;
    const fetch = globalThis.fetch;
    let pending = true;
    globalThis.fetch = (path, options) => {
      if (pending && path === '/api/projects' && (options?.method ?? 'GET') === 'GET') {
        pending = false;
        return fetch(path, { ...options, signal: globalThis.AbortSignal.abort() });
      }
      return fetch(path, options);
    };
  });
  await page.goto(url.origin + '/projects' + url.hash);
  await page.locator('#retry').waitFor();
  assert.deepEqual(await states(), [
    ['loading', ''],
    ['error', ''],
  ]);
  assert.ok(await page.locator('.columns').evaluate((el) => el.inert));
  await outage.dispose();
  await page.locator('#retry').click();
  await page.locator('#list button[aria-current=true]').waitFor();
  assert.equal(await page.locator('.columns').evaluate((el) => el.inert), false);
  assert.equal(await nav.getAttribute('data-project-state'), 'ready');
  assert.equal(exposed, false);
});

test('応答喪失・別タブ切替・復帰・古い取得応答から旧対象を保護する', async (t) => {
  const { repo, aux } = setup(t);
  const { url, request } = await launch(t, repo);
  const post = async (data) =>
    (
      await request('/api/projects', {
        method: 'POST',
        headers: { Origin: url.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    ).json();
  const a = (await post({ action: 'create', name: '甲', directory: repo })).activeProjectId;
  const b = (await post({ action: 'create', name: '乙', directory: aux })).activeProjectId;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const context = await browser.newContext();
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const target = url.origin + '/projects' + url.hash;
  const ready = async (tab, id) => {
    await tab
      .locator('#app-nav[data-project-state=ready][data-active-project-id="' + id + '"]')
      .waitFor();
    await tab.locator('#identity').filter({ hasText: id }).waitFor();
    assert.equal(await tab.locator('.columns').evaluate((el) => el.inert), false);
  };
  const blocked = async () => page.locator('.columns').evaluate((el) => el.inert);
  await page.goto(target);
  await ready(page, b);
  const hold = Promise.withResolvers();
  await page.route(
    '**/api/projects',
    async (route) => {
      const response = await route.fetch();
      hold.resolve({ route, ok: response.ok() });
    },
    { times: 1 },
  );
  await page.locator('#app-project').selectOption(a);
  const { route, ok } = await hold.promise;
  assert.ok(ok);
  assert.ok(await blocked());
  await route.abort();
  await ready(page, a);
  const second = await context.newPage();
  await second.goto(target);
  await ready(second, a);
  await second.locator('#app-project').selectOption(b);
  await ready(second, b);
  await ready(page, b);
  await second.close();
  await page.bringToFront();
  await ready(page, b);
  await page.evaluate(() => {
    const fetch = globalThis.fetch;
    globalThis.fetch = async (...args) => {
      globalThis.fetch = fetch;
      const response = await fetch(...args);
      await new Promise((resolve) => {
        globalThis.releaseStale = resolve;
      });
      return response;
    };
    globalThis.document.dispatchEvent(new Event('ach:project-resync'));
  });
  await page.waitForFunction(() => !!globalThis.releaseStale);
  assert.ok(await blocked());
  await page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
  await ready(page, b);
  const pending = Promise.withResolvers();
  await page.route(
    '**/api/projects',
    (route) => {
      pending.resolve(route);
    },
    { times: 1 },
  );
  await page.locator('#app-project').selectOption(a);
  const switching = await pending.promise;
  assert.equal(switching.request().method(), 'POST');
  await page.evaluate(() => globalThis.releaseStale());
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)),
      ),
  );
  assert.ok(await blocked());
  assert.equal(await page.locator('#app-nav').getAttribute('data-project-state'), 'switching');
  await switching.abort();
  await ready(page, b);
  await post({ action: 'switch', id: a });
  await page.evaluate(() =>
    globalThis.dispatchEvent(new globalThis.PageTransitionEvent('pageshow', { persisted: true })),
  );
  await ready(page, a);
  await post({ action: 'switch', id: b });
  await page.getByLabel('プロジェクト名').fill('誤変更');
  await page.locator('#save').click();
  await ready(page, b);
  const data = await (await request('/api/projects')).json();
  assert.deepEqual(
    data.projects.map((p) => p.name),
    ['甲', '乙'],
  );
});

for (const [path, name] of [
  ['/implementation-chat', '実装チャット'],
  ['/github', 'GitHub'],
]) {
  test(name + 'は導入時だけ表示し、認証用フラグメントと現在地を保つ', async (t) => {
    const { repo } = setup(t);
    const { url } = await launch(t, repo);
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 740 } });
    page.setDefaultTimeout(12000);
    const nav = page.locator('#app-nav');
    let installed = false;
    let exposed = false;
    page.on('request', (req) => {
      const target = new URL(req.url());
      if (
        target.origin !== url.origin ||
        target.search.includes(url.hash.slice(1)) ||
        target.pathname.includes(url.hash.slice(1))
      )
        exposed = true;
    });
    await page.route('**/api/pages', (route) =>
      route.fulfill({
        json: installed ? ['/projects', '/settings', path] : ['/projects', '/settings'],
      }),
    );
    await page.route(
      (target) => target.pathname === path,
      (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<meta charset="utf-8"><link rel="stylesheet" href="/shared/nav.css"><div id="app-nav"></div><script type="module" src="/shared/nav.js"></script>',
        }),
    );
    await page.goto(url.origin + '/projects' + url.hash);
    const github = path === '/github';
    const link = (github ? page.locator('#app-settings') : nav).getByRole('link', { name });
    if (github) await page.locator('#app-footer a[href^="/settings"]').click();
    await page.locator('#app-footer a[href^="/settings"]').waitFor();
    await nav.locator('nav:not(:has(.common)) .track a').first().waitFor({ state: 'attached' });
    assert.equal(await link.count(), 0);
    assert.equal(await nav.locator('a[href^="/implementation-chat"]').count(), 0);
    installed = true;
    await page.reload();
    if (path === '/implementation-chat') {
      const toggle = nav.getByRole('button', { name: '実装', exact: true });
      await toggle.press('Enter');
    }
    await link.click();
    if (github) await nav.locator('.hint strong').filter({ hasText: name }).waitFor();
    else await nav.locator('[aria-current=page]').filter({ hasText: name }).waitFor();
    assert.ok(new URL(page.url()).hash === url.hash);
    assert.equal(new URL(page.url()).pathname, path);
    assert.ok(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.ok(!exposed);
  });
}

test('工程の直接移動と前後移動でタスク・入力・実進捗を維持する', async (t) => {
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
      plans: [plan],
      tasks,
      records: [plan, ...tasks],
      links: [],
    });
  });
  const { url } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const nav = page.locator('#app-nav');
  const step = (key) => nav.locator('.track [data-step="' + key + '"]');
  const current = async (key) => {
    await nav.locator('[aria-current=page][data-step="' + key + '"]').waitFor();
    assert.equal(await nav.locator('.here').count(), 1);
    assert.equal(await nav.locator('.stage').count(), 3);
    assert.equal(await nav.locator('.track a').count(), 7);
    assert.ok(new URL(page.url()).hash === url.hash);
    assert.ok(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth));
  };
  const writes = [];
  page.on('request', (req) => {
    if (req.method() !== 'GET') writes.push(req.method());
  });
  await page.goto(url.origin + '/tasks' + url.hash);
  await current('tasks');
  await page.locator('#list button').filter({ hasText: 'メールの検証' }).press('Enter');
  await page.locator('#title').fill('変更途中');
  page.once('dialog', (dialog) => dialog.dismiss());
  await step('impact').press('Enter');
  assert.equal(await page.locator('#title').inputValue(), '変更途中');
  page.once('dialog', (dialog) => dialog.accept());
  await nav.locator('.move[data-step=impact]').press('Enter');
  await current('impact');
  await page.locator('#scope').waitFor();
  assert.equal(await page.locator('#task').inputValue(), tasks[1].id);
  const impactUrl = page.url();
  await nav.locator('.move[data-step=tasks]').press('Enter');
  await current('tasks');
  const query = new URL(page.url()).searchParams;
  assert.equal(query.get('projectId'), 'PROJECT-a');
  assert.equal(query.get('planId'), plan.id);
  assert.equal(query.get('taskId'), tasks[1].id);
  await page.goto(impactUrl);
  await current('impact');
  await page.locator('#scope').waitFor();
  await step('chat').press('Enter');
  assert.equal(new URL(page.url()).searchParams.has('step'), false);
  await current('chat');
  assert.equal(await page.locator(':focus').getAttribute('id'), 'request');
  await page.locator('#request').fill('下書きを保持');
  await step('impact').press('Enter');
  await current('impact');
  await page.goBack();
  await current('chat');
  page.once('dialog', (dialog) => dialog.dismiss());
  await step('test').click();
  assert.equal(await page.locator('#request').inputValue(), '下書きを保持');
  await page.setViewportSize({ width: 320, height: 780 });
  const toggle = nav.getByRole('button', { name: 'テスト', exact: true });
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
  await nav.locator('.move[data-step=record]').press('Enter');
  await current('record');
  await step('results').press('Enter');
  await current('results');
  await nav.locator('.move[data-step=record]').press('Enter');
  await current('record');
  await step('results').press('Enter');
  await nav.locator('.move[data-step=chat]').press('Enter');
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
    assert.equal(await nav.locator('.track .here a').count(), 1);
    assert.ok(await nav.locator('.move[data-step=impact]').isVisible());
    assert.ok(await nav.locator('.move[data-step=test]').isVisible());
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
    const { repo, aux } = setup(t);
    const c = context(repo);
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
          plans,
          tasks,
          records: [...plans, ...tasks],
          links: [],
        },
        {
          id: 'PROJECT-b',
          name: '案件乙',
          directory: aux,
          plans: [plans[0]],
          records: [plans[0]],
          links: [],
        },
      );
    });
    const { url } = await launch(t, repo);
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 820 } });
    page.setDefaultTimeout(15000);
    const writes = [];
    page.on('request', (req) => {
      if (req.method() === 'POST') writes.push(new URL(req.url()).pathname);
    });
    const nav = page.locator('#app-nav');
    const picker = nav.locator('#app-project');
    const go = async (path) => page.goto(url.origin + path + url.hash);
    const step = async (key) => {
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
    await nav.locator('.move[data-step=impact]').press('Enter');
    await page.locator('#scope').waitFor();
    assert.equal(await page.locator('#task').inputValue(), tasks[2].id);
    await nav.locator('.move[data-step=tasks]').press('Enter');
    await restored();
    await step('test');
    await page
      .locator('#app-nav[data-project-state=ready] .track [aria-current=page][data-step=test]')
      .waitFor();
    await step('results');
    await nav.locator('.move[data-step=chat]').press('Enter');
    await page.locator('#request').waitFor();
    assert.equal(await page.locator('#task').inputValue(), tasks[2].id);
    await step('tasks');
    await restored();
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

test('共通メニューをキーボードで開閉し、本文と認証を保持する', async (t) => {
  const { repo } = setup(t);
  const { url, request } = await launch(t, repo);
  await request('/api/projects', {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'create', name: '合成案件', directory: repo }),
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const menu = page.locator('#app-nav .menu-toggle');
  const drawer = page.locator('#app-drawer');
  const focused = (el) => el.evaluate((node) => node.ownerDocument.activeElement === node);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await page.goto(url.href);
    await page
      .locator('#app-nav[data-project-state=ready] .track [data-step=test]')
      .waitFor({ state: 'attached' });
    assert.equal(await page.locator('.review-row').count(), 0);
    await page.locator('#destinations a[href*="view=cli"]').waitFor();
    assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth));
    await menu.press('Enter');
    await drawer.waitFor();
    assert.ok(await focused(drawer.locator('.drawer-title button')));
    assert.equal(await drawer.locator('[data-step]').count(), 7);
    await page.keyboard.press('Tab');
    assert.ok(await focused(drawer.locator('[data-step=setup]')));
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
    assert.ok(await focused(menu));
    await menu.press('Space');
    await drawer.locator('.drawer-title button').press('Enter');
    await drawer.waitFor({ state: 'detached' });
    assert.ok(await focused(menu));
    const project = await page.locator('#app-project').inputValue();
    for (const path of ['/github', '/ai-settings', '/knowledge']) {
      await menu.press('Enter');
      assert.equal(await drawer.locator('a[href^="' + path + '"]').count(), 0);
      const settings = drawer.locator('nav > button:last-child');
      await settings.press('Enter');
      await page.locator('#app-settings a[href][data-page="' + path + '"]').press('Enter');
      await page.waitForURL((target) => target.pathname === path);
      await page.locator('#app-nav[data-project-state=ready]').waitFor();
      assert.ok(new URL(page.url()).hash === url.hash);
      assert.equal(await page.locator('#app-project').inputValue(), project);
      await page.goBack();
      await page.locator('#app-settings a[href^="/projects"]').waitFor();
    }
    await menu.press('Enter');
    await drawer.locator('a[href^="/design"]').press('Enter');
    await page.locator('#add').click();
    assert.ok(new URL(page.url()).hash === url.hash);
    const input = page.locator('#content');
    const text = '# 合成仕様書\n\n## 入力確認\n- 空欄の場合は案内を表示します。\n'.repeat(25);
    await input.fill(text);
    await page.locator('#preview summary').click();
    await page.locator('#markdown').getByText('合成仕様書').first().waitFor();
    assert.ok(
      await input.evaluate((el) => el.clientHeight >= 280 && el.scrollWidth <= el.clientWidth),
    );
    await menu.press('Space');
    page.once('dialog', (d) => d.dismiss());
    await drawer.locator('.settings-button').press('Enter');
    assert.ok(await drawer.isVisible());
    await page.keyboard.press('Escape');
    page.once('dialog', (d) => d.dismiss());
    await page.locator('#app-footer a[href^="/tasks"]').press('Enter');
    assert.equal(await input.inputValue(), text);
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
  }
});
