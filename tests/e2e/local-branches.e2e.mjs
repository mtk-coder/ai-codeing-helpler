import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { browserTest } from '../helpers/browser-test.mjs';
import { setup, git } from '../helpers/review.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { change } from '../../app/services/projects/registry.mjs';
import { server } from '../../app/server/web.mjs';
import { openRegistry, readProjects, updateProjects } from '../../app/storage/projects.mjs';

// 紐付け欄は閉じて表示される。読み込みの完了を待ってから開く。
async function openLinks(area) {
  const links = area.locator('details:has(.local-links)');
  await links.waitFor();
  await area.locator('#branch-local:enabled').waitFor();
  if (!(await links.evaluate((node) => node.open))) await links.locator('summary').click();
  await links.locator('button').first().waitFor();
}

browserTest('未接続で実履歴・選択タスク・紐付けと解除をPCと狭幅で確認', async (t) => {
  const { repo, aux } = setup(t);
  const run = (...args) =>
    git(repo, '-c', 'user.name=test', '-c', 'user.email=test@example.test', ...args);
  run('branch', '-M', 'main');
  run('switch', '-qc', 'feat/form');
  run('commit', '--allow-empty', '-qm', '入力値を検証');
  run('switch', '-q', 'main');
  run('commit', '--allow-empty', '-qm', '必須項目を定義');
  run('merge', '-q', '--no-ff', 'feat/form', '-m', '申請フォームの検証を統合');
  run('update-ref', 'refs/remotes/team/main', 'HEAD');
  run('update-ref', 'refs/remotes/upstream/form', 'feat/form');
  const c = openRegistry(null, aux);
  const tasks = ['必須項目を定義', 'フォームの検証'].map((title, i) => ({
    id: 'TASK-' + (i + 1),
    title,
    planId: 'PLAN-1',
    dependsOn: [],
    status: 'pending',
    specIds: [],
  }));
  updateProjects(c, (db) => {
    change(db, { action: 'create', directory: repo, name: '申請管理' });
    const plan = { id: 'PLAN-1', title: '入力フォーム', steps: [], specIds: [] };
    Object.assign(db.projects[0], {
      plans: [plan],
      tasks,
      records: [plan, ...tasks],
      links: tasks.map((task) => ({ fromId: plan.id, toId: task.id, relation: 'hasTask' })),
      branchPlans: [
        {
          repositoryId: 5,
          planId: plan.id,
          rows: [{ branchName: 'feat/form', assignee: 'AI Bot', order: 1 }],
        },
      ],
    });
  });
  const gitState = () => [
    run('show-ref', '--head'),
    run('reflog', '--all'),
    run('count-objects', '-v'),
    readFileSync(join(repo, '.git', 'index')),
  ];
  const initial = gitState();
  const before = readProjects(c);
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.split('Dashboard: ')[1]);
  });
  const srv = server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const headers = {
    Origin: base.origin,
    Authorization: 'Bearer ' + base.hash.slice(1),
    'Content-Type': 'application/json',
  };
  const post = (path, body, extra = {}) =>
    fetch(base.origin + path, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    });
  for (const extra of [
    { Origin: 'https://example.invalid' },
    { Authorization: 'Bearer invalid' },
  ]) {
    const response = await post('/api/tasks/branches', { action: 'localTarget' }, extra);
    assert.ok([401, 403].includes(response.status));
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1340, height: 1050 } });
  page.setDefaultTimeout(15000);
  const unexpected = [];
  await page.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== base.origin || u.pathname.startsWith('/api/github')) {
      unexpected.push(u.pathname);
      return route.abort();
    }
    return route.continue();
  });
  const selection = { projectId: before.activeProjectId, planId: 'PLAN-1', taskId: 'TASK-2' };
  const go = async (view) =>
    page.goto(base.origin + '/tasks?' + new URLSearchParams({ ...selection, ...view }) + base.hash);
  await go({ view: 'branches' });
  const area = page.locator('#branches');
  const submit = area.locator('.local-links button');
  await openLinks(area);
  assert.equal(await area.locator('.local-links select').first().inputValue(), 'TASK-2');
  const rows = area.locator('.branch-tree').first().locator('.branch-row:visible');
  assert.deepEqual(await rows.allTextContents(), ['* main', '└─feat/form']);
  assert.deepEqual(readProjects(c), before);
  assert.deepEqual(gitState(), initial);
  await area.locator('.local-links select').last().selectOption('refs/heads/feat/form');
  await submit.click();
  await area.getByText('紐付けを解除', { exact: true }).waitFor();
  const saved = readProjects(openRegistry(null, aux)).projects[0];
  assert.deepEqual(saved.tasks, tasks);
  assert.deepEqual(saved.branchPlans, before.projects[0].branchPlans);
  assert.equal(saved.localBranchLinks[0].ref, 'refs/heads/feat/form');
  for (const width of [1340, 360]) {
    await page.setViewportSize({ width, height: 1050 });
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
    if (process.env.ACH_BRANCH_IMAGES)
      await area.screenshot({
        path: join(process.env.ACH_BRANCH_IMAGES, 'local-' + width + '.png'),
      });
  }
  await go({});
  await page.locator('#list button[value="TASK-2"] + div .branch-links').waitFor();
  await go({ view: 'branches' });
  await openLinks(area);
  await area.locator('.local-links select').last().selectOption('refs/heads/feat/form');
  await submit.click();
  await area.getByText('紐付けを解除しました。', { exact: true }).waitFor();
  assert.deepEqual(readProjects(c).projects[0].localBranchLinks, []);
  assert.deepEqual(gitState(), initial);
  if (existsSync(new URL('../../front/layouts/routes.js', import.meta.url))) {
    await page.setViewportSize({ width: 1340, height: 1050 });
    const move = async (view, id) => {
      await page.locator('.screen-links a[href*="view=' + view + '"]').click();
      const query = new URL(page.url()).searchParams;
      assert.equal(query.get('projectId'), selection.projectId);
      assert.equal(query.get('planId'), selection.planId);
      assert.equal(query.get('taskId'), id);
    };
    await go({ view: 'list' });
    await page.locator('#list button[value="TASK-1"]').click();
    await move('branches', 'TASK-1');
    await openLinks(area);
    const picker = area.locator('.local-links select').first();
    assert.equal(await picker.inputValue(), 'TASK-1');
    await picker.selectOption('TASK-2');
    await submit.click();
    await area.getByText('紐付けを解除', { exact: true }).waitFor();
    await move('list', 'TASK-2');
    await page.locator('#list button[value="TASK-2"] + div .branch-links').waitFor();
    if (process.env.ACH_BRANCH_IMAGES)
      await page
        .locator('#list')
        .screenshot({ path: join(process.env.ACH_BRANCH_IMAGES, 'list.png') });
    await move('branches', 'TASK-2');
    await area.getByText('紐付けを解除', { exact: true }).click();
    await area.getByText('紐付けを解除しました。', { exact: true }).waitFor();
    await move('list', 'TASK-2');
    assert.equal(await page.locator('#list .branch-links').count(), 0);
    for (const mismatch of [{ planId: 'missing' }, { projectId: 'missing' }]) {
      await go({ view: 'branches', ...mismatch });
      await page.locator('#message.error').waitFor();
      assert.ok(await area.isHidden());
    }
    updateProjects(c, (db) => {
      Object.assign(db.projects[0], { plans: [], tasks: [], records: [], links: [] });
    });
    const empty = readProjects(c);
    await page.goto(base.origin + '/tasks?view=branches' + base.hash);
    await rows.first().waitFor();
    assert.deepEqual(await rows.allTextContents(), ['* main', '└─feat/form']);
    assert.equal(await submit.count(), 0);
    assert.deepEqual(readProjects(c), empty);
    assert.deepEqual(gitState(), initial);
    if (process.env.ACH_BRANCH_IMAGES)
      await area.screenshot({ path: join(process.env.ACH_BRANCH_IMAGES, 'no-plan.png') });
  }
  assert.deepEqual(unexpected, []);
});

browserTest(
  '実枝の進行・改名・旧名再利用と旧関連を再起動後も区別し、計画とタスクを同期',
  async (t) => {
    const { repo, aux } = setup(t);
    const run = (...args) =>
      git(repo, '-c', 'user.name=test', '-c', 'user.email=test@example.test', ...args);
    run('branch', '-M', 'main');
    run('switch', '-qc', 'topic');
    for (const name of ['one', 'two']) run('update-ref', 'refs/remotes/' + name + '/topic', 'HEAD');
    const c = openRegistry(null, aux);
    const plans = ['A', 'B'].map((id) => ({ id, title: id, steps: [], specIds: [] }));
    const tasks = ['A1', 'A2', 'B1'].map((id) => ({
      id: 'TASK-' + id,
      title: id,
      planId: id[0],
      dependsOn: [],
      specIds: [],
      status: 'pending',
    }));
    updateProjects(c, (db) => {
      change(db, { action: 'create', name: '編集', directory: repo });
      Object.assign(db.projects[0], {
        plans,
        tasks,
        records: [...plans, ...tasks],
        links: tasks.map((t) => ({ fromId: t.planId, toId: t.id, relation: 'hasTask' })),
      });
    });
    const projectId = readProjects(c).activeProjectId;
    const stored = () => readProjects(c).projects[0].localBranchLinks;
    let base, srv;
    t.mock.method(console, 'log', (line) => {
      base = new URL(line.split('Dashboard: ')[1]);
    });
    const start = async () => {
      srv = server(openRegistry(null, aux), 0);
      await once(srv, 'listening');
    };
    await start();
    t.after(() => stopServer(srv));
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(18000);
    const unexpected = [];
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== base.origin || u.pathname.startsWith('/api/github')) {
        unexpected.push(u.pathname);
        return route.abort();
      }
      return route.continue();
    });
    const area = page.locator('#branches');
    const task = area.locator('.local-links select').first();
    const branch = area.locator('.local-links select').last();
    const submit = area.locator('.local-links button');
    const show = async (view = 'branches') => {
      await page.goto(
        base.origin +
          '/tasks?' +
          new URLSearchParams({ view, projectId, planId: 'A', taskId: 'TASK-A2' }) +
          base.hash,
      );
      if (view === 'branches') await openLinks(area);
      else await page.locator('#list button[aria-current=true]').waitFor();
    };
    const refresh = async () => {
      await page.reload();
      await openLinks(area);
    };
    const pick = async (id) => {
      await page.locator('#list button[value="' + id + '"]').click();
      assert.equal(await task.inputValue(), id);
    };
    const linked = async () => area.getByText('紐付けを解除', { exact: true }).waitFor();
    await show();
    if (!existsSync(new URL('../../front/layouts/routes.js', import.meta.url))) {
      await pick('TASK-A1');
      await pick('TASK-A2');
    }
    await task.selectOption('TASK-A1');
    assert.equal(await page.locator('#list [aria-current=true]').getAttribute('value'), 'TASK-A1');
    for (const [plan, id] of [
      ['B', 'TASK-B1'],
      ['A', 'TASK-A1'],
    ]) {
      await page.locator('#plan').selectOption(plan);
      await page
        .locator('#list button[value="' + id + '"][aria-current=true]')
        .waitFor({ state: 'attached' });
      await openLinks(area);
      assert.equal(await task.inputValue(), id);
    }
    await task.selectOption('TASK-A2');
    await submit.click();
    await linked();
    assert.equal(stored()[0].taskId, 'TASK-A2');
    const original = stored()[0];
    run('commit', '--allow-empty', '-qm', '通常の進行');
    await refresh();
    await linked();
    assert.deepEqual(stored(), [original]);
    run('branch', '-m', 'renamed');
    await refresh();
    await area.getByText(/現在見つからない枝/).waitFor();
    await area.getByText('保存した関連を解除', { exact: true }).waitFor();
    assert.deepEqual(stored(), [original]);
    // 旧先端からの早送りでも、旧名で作り直した別の枝は関連付けない。
    run('branch', 'topic', 'HEAD');
    await page.goto('about:blank');
    await stopServer(srv);
    await start();
    await show();
    await area.getByText(/継続性を要確認/).waitFor();
    const topic = area.getByRole('button', { name: 'topic', exact: true });
    await topic.click();
    assert.equal(await area.locator('.branch-task').count(), 0);
    await topic.click();
    assert.deepEqual(stored(), [original]);
    await branch.selectOption('refs/heads/topic');
    page.once('dialog', (d) => d.dismiss());
    await submit.click();
    assert.deepEqual(stored(), [original]);
    page.once('dialog', (d) => d.accept());
    await submit.click();
    await linked();
    await topic.click();
    await area.locator('.branch-task').filter({ hasText: 'TASK-A2' }).waitFor();
    assert.notEqual(stored()[0].id, original.id);
    run('branch', '-D', 'topic');
    await show('list');
    await page
      .locator('#branch-saved')
      .getByText(/現在見つからない枝/)
      .waitFor();
    await page.locator('#branch-saved button').click();
    await page.locator('#branch-saved').getByText('紐付けを解除しました。').waitFor();
    assert.deepEqual(stored(), []);
    updateProjects(c, (db) => {
      db.projects[0].localBranchLinks = [
        {
          gitRoot: original.gitRoot,
          planId: 'A',
          taskId: 'TASK-A2',
          ref: 'refs/remotes/one/topic',
        },
      ];
    });
    const legacy = readProjects(c);
    await show();
    await area.getByText(/継続性を要確認/).waitFor();
    assert.deepEqual(readProjects(c), legacy);
    await branch.selectOption('refs/remotes/two/topic');
    await submit.click();
    await linked();
    assert.deepEqual(
      stored().map((l) => l.ref),
      ['refs/remotes/one/topic', 'refs/remotes/two/topic'],
    );
    await area.getByText('保存した関連を解除', { exact: true }).click();
    await area.getByText('紐付けを解除しました。').waitFor();
    assert.deepEqual(
      stored().map((l) => l.ref),
      ['refs/remotes/two/topic'],
    );
    assert.deepEqual(readProjects(c).projects[0].tasks, tasks);
    assert.deepEqual(unexpected, []);
  },
);
