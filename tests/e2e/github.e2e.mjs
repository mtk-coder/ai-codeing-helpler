import { openRegistry, updateProjects, readProjects } from '../../app/storage/projects.mjs';
import { setup, git } from '../helpers/review.mjs';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { browserTest } from '../helpers/browser-test.mjs';
import { mockGitHub } from '../helpers/github.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { server } from '../../app/server/web.mjs';

browserTest('GitHub 模擬接続・Issue 表示切替・案件切替と失効', async (t) => {
  const { aux, repo: root } = setup(t);
  const c = openRegistry(null, aux);
  git(root, 'remote', 'add', 'origin', 'git@github.com:Team/Repo.git');
  const { repo } = setup(t);
  updateProjects(c, (db) => {
    const plan = { id: 'PLAN-1', steps: [] };
    const tasks = ['done', 'pending'].map((status, i) => ({
      id: 'TASK-' + (i + 1),
      planId: plan.id,
      title: '検索結果の並び順を確認する',
      status,
    }));
    db.activeProjectId = 'PROJECT-1';
    db.projects.push(
      {
        id: 'PROJECT-1',
        name: '案件A',
        directory: root,
        tasks,
        plans: [plan],
        records: [plan, ...tasks],
        links: tasks.map((task) => ({ fromId: plan.id, toId: task.id, relation: 'hasTask' })),
      },
      {
        id: 'PROJECT-2',
        name: '案件B',
        directory: repo,
        records: [],
        links: [],
        tasks: [],
      },
    );
  });
  const mock = mockGitHub();
  const issues = [
    { number: 1, title: '検索結果の並び順を確認する', assignees: [] },
    { number: 2, pull_request: {} },
    { number: 3, title: '設定画面の説明を見直す', assignees: [{}, {}] },
    { number: 4, title: 'モバイル表示を確認する' },
    { number: 5, title: '長い件名の折り返し <img> ' + 'x'.repeat(100), assignees: [] },
  ];
  mock.delay = Response.json(issues);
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
    t.after(() => stopServer(srv));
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
  const page = await browser.newPage({ hasTouch: true });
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
  assert.deepEqual(await page.locator('.issue-board summary').allTextContents(), [
    '担当者なし2件',
    '担当者あり1件',
    '割り当て不明1件',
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
  const progress = page.getByRole('button', { name: '進捗別' });
  await progress.tap();
  const card = page.locator('[data-number="1"]');
  const active = page.locator('[data-status="in_progress"]');
  const done = page.locator('[data-status="done"]');
  const doneTab = page.getByRole('tab', { name: /^完了/ });
  const activeTab = page.getByRole('tab', { name: /^未着手・作業中/ });
  const notice = page.locator('#detail [role=status]');
  const saved = () =>
    readProjects(openRegistry(null, aux)).projects[0].githubIssueProgress?.[5]?.[1];
  await card.locator('select').tap();
  await page.keyboard.press('Escape');
  await card.locator('select').selectOption('in_progress');
  await active.locator('[data-number="1"]').waitFor();
  assert.equal(saved().status, 'in_progress');
  assert.ok(
    await page
      .locator('html')
      .evaluate((el) => el.scrollWidth <= el.ownerDocument.defaultView.innerWidth),
  );
  if (process.env.ACH_BOARD_CAPTURE)
    await page
      .locator('.board-view')
      .screenshot({ path: 'docs/screens/github/progress-mobile.png' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('.issue-board').evaluate((el) => el.scrollIntoView({ block: 'center' }));

  if (process.env.ACH_BOARD_CAPTURE)
    await page.locator('.board-view').screenshot({ path: 'docs/screens/github/progress-pc.png' });
  const source = await card.locator('a').boundingBox();
  const dest = await doneTab.boundingBox();

  await page.mouse.move(source.x + 5, source.y + 3);
  await page.mouse.down();
  await page.mouse.move(dest.x + 20, dest.y + 20, { steps: 15 });
  await page.mouse.move(dest.x + 25, dest.y + 22);

  await page.locator('.drop-target').waitFor();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.locator('.drop-target').waitFor({ state: 'detached' });
  assert.equal(saved().status, 'in_progress');
  await card.dragTo(doneTab);
  await notice.filter({ hasText: '「完了」タブに表示します' }).waitFor();
  assert.match(await notice.innerText(), /作業中 → 完了/);
  assert.equal(await card.count(), 0);
  await doneTab.click();
  await done.locator('[data-number="1"]').waitFor();
  // 列が1つだけのタブでは、列の見出しにタブの名前と件数を重ねない。
  await done.getByRole('heading', { name: /^完了の\s?一覧$/ }).waitFor();
  assert.doesNotMatch(await done.locator('summary').innerText(), /1件/);
  if (process.env.ACH_BOARD_CAPTURE)
    await page
      .locator('.board-view')
      .screenshot({ path: 'docs/screens/github/progress-done-pc.png' });
  await page.route('**/api/github', (route) => route.abort(), { times: 1 });
  await card.locator('select').press('ArrowUp');
  await notice.filter({ hasText: '保存結果' }).waitFor();
  assert.equal(await card.locator('select').inputValue(), 'done');
  assert.equal(saved().status, 'done');
  await list.click();
  assert.match(await page.locator('#detail li').first().innerText(), /ローカル・完了/);
  assert.deepEqual(await links(), expected.slice(0, 1));
  await activeTab.click();
  assert.deepEqual(await links(), expected.slice(1));
  assert.equal(mock.calls.length, before);
  assert.equal(await page.inputValue('#query'), 'team');
  assert.equal(await page.locator('[data-repo="5"]').getAttribute('aria-pressed'), 'true');
  await page.reload();
  await page.waitForSelector('#account:text("sample")');
  await page.click('#refresh');
  mock.delay = Response.json(issues);
  await page.click('[data-repo="5"]');
  await progress.click();
  await doneTab.click();
  await done.locator('[data-number="1"]').waitFor();
  await card.locator('select').press('ArrowUp');
  await notice.filter({ hasText: '完了 → 作業中' }).waitFor();
  await activeTab.click();
  await active.locator('[data-number="1"]').waitFor();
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
  await progress.click();
  await page.setViewportSize({ width: 360, height: 900 });
  await page.locator('.issue-board').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await card.dragTo(doneTab);
  await notice.filter({ hasText: '作業中 → 完了' }).waitFor();
  await doneTab.click();
  await done.locator('[data-number="1"]').waitFor();
  assert.equal(saved().status, 'done');
  assert.deepEqual(
    readProjects(c).projects[0].tasks.map((t) => t.status),
    ['done', 'pending'],
  );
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
