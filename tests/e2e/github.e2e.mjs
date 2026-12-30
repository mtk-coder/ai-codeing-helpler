import { updateProjects, readProjects } from '../../app/storage/projects.mjs';
import { setup } from '../helpers/review.mjs';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { browserTest } from '../helpers/browser-test.mjs';
import { fixture, mockGitHub } from '../helpers/github.mjs';
import { server } from '../../app/server/web.mjs';

browserTest('GitHub 模擬接続・Issue 表示切替・案件切替と失効', async (t) => {
  const c = fixture(t);
  const { repo } = setup(t);
  updateProjects(c, (db) => {
    db.projects.push({
      id: 'PROJECT-2',
      name: '案件B',
      directory: repo,
      records: [],
      links: [],
      tasks: [],
    });
  });
  const mock = mockGitHub();
  mock.delay = Promise.resolve(
    Response.json([
      { number: 1, title: '検索結果の並び順を確認する', assignees: [] },
      { number: 2, pull_request: {} },
      { number: 3, title: '設定画面の説明を見直す', assignees: [{}, {}] },
      { number: 4, title: 'モバイル表示を確認する' },
      { number: 5, title: '長い件名の折り返し <img> ' + 'x'.repeat(100), assignees: [] },
    ]),
  );
  const native = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) =>
    String(url).startsWith('http://127.0.0.1:') ? native(url, options) : mock.fetch(url, options),
  );
  delete process.env.ACH_GITHUB_CLIENT_ID;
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
  assert.equal((await status(first)).status, 200);
  const headers = { Authorization: 'Bearer ' + first.hash.slice(1) };
  const path = first.origin + '/api/github';
  const { version } = await (await status(first)).json();
  for (const origin of [undefined, 'https://example.invalid']) {
    const response = await fetch(path, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        ...(origin && { Origin: origin }),
      },
      body: JSON.stringify({ action: 'login', version }),
    });
    assert.equal(response.status, 403);
  }
  for (const suffix of ['/api/state', '/api/diff/staged', '/api/diff/unstaged']) {
    const response = await fetch(first.origin + suffix, { headers });
    assert.equal(response.status, 200);
  }
  assert.equal((await fetch(first.origin + '/api/github')).status, 403);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === first.origin ? route.continue() : route.abort(),
  );
  await page.goto(first.href);
  await page.locator('#app-footer a[href^="/settings"]').click();
  const nav = page.locator('#app-settings a[href^="/github"]');
  await nav.click();
  await page.getByRole('button', { name: 'GitHubと連携' }).waitFor();
  assert.equal(
    await page.locator('#install a').getAttribute('href'),
    'https://github.com/apps/ai-coding-helper-by-mtk-coder/installations/new',
  );
  assert.match(await page.locator('#setup').innerText(), /Only select repositories/);
  assert.match(await page.locator('#setup').innerText(), /承認待ち/);
  assert.equal(mock.calls.length, 0);
  await page.click('#login');
  await page.waitForSelector('#code:text("TEST-CODE")');
  assert.equal(mock.clientId, 'Iv23liRiW992CWPXvuCm');
  await page.click('#cancel');
  await page.click('#login');
  await page.locator('.screen-links a[href*=repositories]').click();
  await page.fill('#query', 'team');
  await page.press('#query', 'Enter');
  await page.click('[data-repo="5"]');
  await page.waitForSelector('#detail:has-text("レビュー待ち")');
  await page.waitForSelector('#detail:has-text("最新レビュー 変更要求")');
  assert.equal(await page.locator('#detail img').count(), 0);
  assert.ok(!/hidden-(device|access|refresh)/.test((await page.content()) + page.url()));
  assert.equal((await (await status(other)).json()).login, undefined);
  const list = page.getByRole('button', { name: '一覧', exact: true });
  const board = page.getByRole('button', { name: 'ボード', exact: true });
  const links = () =>
    page
      .locator('#detail a[href*="/issues/"]')
      .evaluateAll((nodes) => nodes.map((n) => n.href).sort());
  const expected = [1, 3, 4, 5].map((n) => 'https://github.com/team/repo/issues/' + n);
  const before = mock.calls.length;
  assert.deepEqual(await links(), expected);
  await list.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  assert.equal(await board.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await links(), expected);
  assert.deepEqual(await page.locator('.issue-board h3').allTextContents(), [
    '担当者なし　2 件',
    '担当者あり　1 件',
    '割り当て不明　1 件',
  ]);
  await page.setViewportSize({ width: 360, height: 800 });
  assert.ok(
    await page
      .locator('.issue-board')
      .evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.ownerDocument.documentElement.scrollWidth <= el.ownerDocument.defaultView.innerWidth,
      ),
  );
  await list.press('Enter');
  assert.deepEqual(await links(), expected);
  assert.equal(await page.inputValue('#query'), 'team');
  assert.equal(await page.locator('[data-repo="5"]').getAttribute('aria-pressed'), 'true');
  assert.equal(mock.calls.length, before);
  mock.delay = Promise.resolve(Response.json([]));
  await page.setViewportSize({ width: 1280, height: 720 });
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: '紐付ける' }).click();
  await page.getByText('完了 1 / 2 件', { exact: false }).waitFor();
  await board.click();
  assert.equal(await page.locator('.issue-board p').count(), 2);
  mock.delay = undefined;
  await page.click('#refresh');
  await board.click();
  assert.deepEqual(await links(), expected.slice(0, 1));
  page.once('dialog', (dialog) => dialog.accept());
  await Promise.all([page.waitForEvent('load'), page.selectOption('#app-project', 'PROJECT-2')]);
  await page.waitForSelector('#account:text("sample")');
  assert.equal(readProjects(c).activeProjectId, 'PROJECT-2');
  assert.equal(await page.locator('#detail').innerText(), '');
  assert.equal(await page.inputValue('#query'), '');
  await page.click('#search button.primary');
  await page.click('[data-repo="5"]');
  await board.click();
  assert.equal(await page.locator('#detail img').count(), 0);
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
  process.env.ACH_GITHUB_CLIENT_ID = 'synthetic';
  await page.goto(first.origin + '/github?view=connect' + first.hash);
  await page.waitForSelector('#login');
  assert.equal(await page.locator('#install a').count(), 0);
  await page.click('#login');
  await page.waitForSelector('#code:text("TEST-CODE")');
  assert.equal(mock.clientId, 'synthetic');
});
