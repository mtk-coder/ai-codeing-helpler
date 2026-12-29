import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { setup, launch } from '../helpers/review.mjs';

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
  await nav.getByRole('link', { name: 'ナレッジ' }).waitFor();
  assert.equal(await nav.locator('[aria-current=page]').textContent(), 'プロジェクト管理');
  const paths = await (await request('/api/pages')).json();
  const links = await nav.locator('a').evaluateAll((items) => items.map((a) => a.pathname));
  assert.deepEqual(links.sort(), paths.sort());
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
  await nav.getByRole('link', { name: 'ナレッジ' }).press('Enter');
  await page.waitForURL((target) => target.pathname === '/knowledge');
  assert.equal(new URL(page.url()).pathname, '/knowledge');
  assert.ok(new URL(page.url()).hash === url.hash);
  assert.equal(exposed, false);
  await page.route('**/api/projects', (route) => route.abort(), { times: 1 });
  await page.goto(url.origin + '/projects' + url.hash);
  await page.locator('#retry').waitFor();
  assert.deepEqual(await states(), [
    ['loading', ''],
    ['error', ''],
  ]);
  assert.ok(await page.locator('.columns').evaluate((el) => el.inert));
  await page.locator('#retry').click();
  await page.locator('#list button[aria-current=true]').waitFor();
});
