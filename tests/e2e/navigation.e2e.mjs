import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage, taskRecords } from '../helpers/review-browser.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { chromium } from 'playwright';

test('共通ナビで切替・再読込・画面遷移を行い、認証情報を外に出さない', async (t) => {
  const { repo, aux, launch } = reviewWorkspace(t);
  const { url, request } = await launch();
  const page = await reviewPage(t, { viewport: { width: 320, height: 750 } });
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
  assert.match(await page.title(), /Waterfall Dev Assistant$/);
  assert.equal(await nav.locator('.mobile-brand').innerText(), 'Waterfall Dev Assistant');
  assert.equal(await nav.locator('.brand').textContent(), 'Waterfall Dev Assistant');
  assert.ok(await picker.isDisabled());
  assert.deepEqual(await states(), [
    ['loading', ''],
    ['ready', ''],
  ]);
  await page.locator('#app-footer a[href^="/settings"]').waitFor();
  assert.equal(await nav.locator('[aria-current=page]').getAttribute('data-step'), 'setup');
  const paths = await (await request('/api/pages')).json();
  const links = await nav.locator('a').evaluateAll((items) => items.map((a) => a.pathname));
  const managed = ['/github', '/ai-settings', '/knowledge'];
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
  const { repo, aux, launch } = reviewWorkspace(t);
  const { url, request } = await launch();
  const post = async (data) => (await request('/api/projects', data)).json();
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
    const { launch } = reviewWorkspace(t);
    const { url } = await launch();
    const page = await reviewPage(t, { viewport: { width: 320, height: 740 } });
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
      await nav.locator('.menu-toggle').click();
      const toggle = nav.getByRole('button', { name: '2 実装', exact: true });
      await toggle.press('Enter');
    }
    await link.click();
    if (github) await nav.locator('.hint strong').filter({ hasText: '接続' }).waitFor();
    else
      await nav
        .locator('[aria-current=page]')
        .filter({ hasText: name })
        .waitFor({ state: 'attached' });
    assert.ok(new URL(page.url()).hash === url.hash);
    assert.equal(new URL(page.url()).pathname, path);
    assert.ok(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.ok(!exposed);
  });
}

test('共通メニューをキーボードで開閉し、本文と認証を保持する', async (t) => {
  const { repo, launch } = reviewWorkspace(t);
  const { url, request } = await launch();
  await request('/api/projects', { action: 'create', name: '合成案件', directory: repo });
  const page = await reviewPage(t);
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
    assert.ok(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth));
    if (width > 960) {
      assert.ok(await menu.isHidden());
      assert.ok(await page.locator('.rail').isVisible());
      assert.equal(await page.locator('.expand[aria-expanded=true]').count(), 1);
      await page.locator('.settings-button').press('Enter');
      await page.locator('#app-settings').waitFor();
      continue;
    }
    await menu.press('Enter');
    await drawer.waitFor();
    assert.ok(await focused(drawer.locator('.drawer-title button')));
    assert.equal(await drawer.locator('[data-step]').count(), 7);
    await page.keyboard.press('Tab');
    assert.ok(await focused(drawer.locator('.home-link')));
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
      const settings = drawer.locator('.settings-button');
      await settings.press('Enter');
      await page.locator('#app-settings a[href][data-page="' + path + '"]').press('Enter');
      await page.waitForURL((target) => target.pathname === path);
      await page.locator('#app-nav[data-project-state=ready]').waitFor();
      assert.ok(new URL(page.url()).hash === url.hash);
      assert.equal(await page.locator('#app-project').inputValue(), project);
      await page.goBack();
      // 画面一覧の取得前から出る項目ではなく、取得後に出る項目を待つ。
      await page.locator('#app-settings a[href][data-page="' + path + '"]').waitFor();
    }
    await menu.press('Enter');
    await drawer.getByRole('button', { name: '1 設計', exact: true }).press('Enter');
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

test('案件の集計、検索、状態、差分の対象と失敗時の表示を確認する', async (t) => {
  const { repo, registry, launch } = reviewWorkspace(t);
  const tasks = ['pending', 'in_progress', 'done', 'awaiting_approval', 'in_progress', 'done'].map(
    (status, i) => ({
      title: '検証項目' + i,
      status,
      id: 'TASK-00000000-0000-4000-8000-00000000000' + i,
      planId: 'PLAN-1',
      specIds: [],
      dependsOn: [],
      stepId: null,
      checkpoint: i === 4 ? { checked: [], remaining: ['確認'] } : null,
    }),
  );
  updateProjects(registry, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects.push({
      id: db.activeProjectId,
      name: '確認用',
      directory: repo,
      ...taskRecords(tasks),
    });
  });
  const { url } = await launch();
  const page = await reviewPage(t);
  page.setDefaultTimeout(10000);
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await page.goto(url.href);
    await page.getByRole('progressbar').waitFor();
    assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '33');
    assert.deepEqual(await page.locator('.metrics > div + div strong').allTextContents(), [
      '6',
      '1',
      '1',
      '2',
    ]);
    assert.equal(await page.locator('tbody tr').count(), 4);
    await page.getByRole('tab', { name: '完了 2件' }).click();
    assert.deepEqual(await page.locator('tbody a').allTextContents(), ['検証項目2', '検証項目5']);
    await page.getByLabel('状態でフィルター').selectOption('paused');
    assert.equal(await page.locator('tbody a').textContent(), '検証項目4');
    await page.getByLabel('タスクを検索').fill('検証項目3');
    await page.getByText('条件に一致するタスクはありません。').waitFor();
    await page.getByLabel('状態でフィルター').selectOption('');
    assert.equal(await page.locator('tbody a').textContent(), '検証項目3');
    assert.ok(await page.locator('html').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.getByRole('link', { name: '差分を確認', exact: true }).press('Enter');
    await page.waitForURL((u) => u.pathname === '/review');
    const dest = new URL(page.url());
    assert.ok(dest.hash === url.hash);
    assert.equal(dest.searchParams.get('view'), 'blocks');
    assert.equal(dest.searchParams.get('taskId'), tasks[3].id);
    assert.equal(dest.searchParams.get('planId'), 'PLAN-1');
    assert.equal(dest.searchParams.get('projectId'), 'PROJECT-a');
  }
  await page.route('**/api/implementation?dashboard', (r) => r.abort());
  await page.goto(url.href);
  await page.getByText(/進捗を取得できません/).waitFor();
  assert.equal(await page.locator('.review-action').count(), 0);
});
