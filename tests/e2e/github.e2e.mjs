import { once } from 'node:events';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { browserTest } from '../helpers/browser-test.mjs';
import { fixture, mockGitHub } from '../helpers/github.mjs';
import { server } from '../../app/server/web.mjs';

browserTest('GitHub 配信・サーバー分離・模擬ログインと失効', async (t) => {
  const c = fixture(t);
  const mock = mockGitHub();
  const native = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) =>
    String(url).startsWith('http://127.0.0.1:') ? native(url, options) : mock.fetch(url, options),
  );
  const before = process.env.ACH_GITHUB_CLIENT_ID;
  process.env.ACH_GITHUB_CLIENT_ID = 'fake';
  t.after(() => {
    if (before === undefined) delete process.env.ACH_GITHUB_CLIENT_ID;
    else process.env.ACH_GITHUB_CLIENT_ID = before;
  });
  let url;
  t.mock.method(console, 'log', (line) => {
    url = new URL(line.split('Dashboard: ')[1]);
  });
  async function start() {
    const srv = server(c, 0);
    t.after(() => srv.close());
    await once(srv, 'listening');
    return url;
  }
  const first = await start();
  const other = await start();
  const status = async (target) =>
    fetch(target.origin + '/api/github', {
      headers: { Authorization: 'Bearer ' + target.hash.slice(1) },
    });
  if ((await status(first)).status === 404) return t.skip('共通配信側の GitHub ルート導入後に実施');
  assert.equal((await fetch(first.origin + '/api/github')).status, 403);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === first.origin ? route.continue() : route.abort(),
  );
  await page.goto(first.href);
  const nav = page.locator('nav a[href^="/github"]');
  await page.locator('nav a').first().waitFor();
  if (process.env.ACH_REQUIRE_GITHUB_NAV) assert.equal(await nav.count(), 1);
  if (await nav.count()) await nav.click();
  else await page.goto(first.origin + '/github' + first.hash);
  await page.click('#login');
  await page.waitForSelector('#code:text("TEST-CODE")');
  await page.click('#cancel');
  await page.click('#login');
  await page.click('[data-repo="5"]');
  await page.waitForSelector('#detail:has-text("レビュー待ち")');
  assert.equal(await page.locator('#detail img').count(), 0);
  assert.ok(!/hidden-(device|access|refresh)/.test((await page.content()) + page.url()));
  assert.equal((await (await status(other)).json()).login, undefined);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: '紐付ける' }).click();
  await page.getByText('完了 1 / 2 件', { exact: false }).waitFor();
  let release;
  mock.delay = new Promise((resolve) => {
    release = resolve;
  });
  const calls = mock.calls.length;
  await page.click('#refresh');
  for (let i = 0; i < 100 && mock.calls.length < calls + 3; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.equal(mock.calls.at(-1)[1], '/repos/team/repo/issues');
  await page.click('#logout');
  await page.waitForSelector('#login');
  release(Response.json([]));
  mock.login = 'another';
  await page.click('#login');
  await page.waitForSelector('#account:text("another")');
  await page.waitForSelector('[data-repo="5"]');
  assert.equal(await page.locator('#detail').innerText(), '');
  mock.invalid = true;
  await page.click('#refresh');
  await page.waitForSelector('#notice:text("失効")');
  assert.equal(await page.locator('#results').innerText(), '');
});
