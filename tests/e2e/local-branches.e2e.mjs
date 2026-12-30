import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { browserTest } from '../helpers/browser-test.mjs';
import { setup, git } from '../helpers/review.mjs';
import { change } from '../../app/services/projects/registry.mjs';
import { server } from '../../app/server/web.mjs';
import { openRegistry, readProjects, updateProjects } from '../../app/storage/projects.mjs';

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
  t.after(() => srv.close());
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
  await submit.waitFor();
  assert.equal(await area.locator('.local-links select').first().inputValue(), 'TASK-2');
  assert.equal(await area.locator('.log-entry').count(), 4);
  assert.equal(await area.locator('.log-entry:first-child path').count(), 2);
  assert.equal(await area.locator('.log-entry .working').count(), 1);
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
    assert.ok(
      await area
        .locator('.log-entry svg')
        .evaluateAll((nodes) => nodes.every((n) => n.clientHeight > 30)),
    );
    if (process.env.ACH_BRANCH_IMAGES)
      await area.screenshot({
        path: join(process.env.ACH_BRANCH_IMAGES, 'local-' + width + '.png'),
      });
  }
  await go({});
  await page.locator('#list button[value="TASK-2"] .branch-links').waitFor();
  await go({ view: 'branches' });
  await submit.waitFor();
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
    await submit.waitFor();
    const picker = area.locator('.local-links select').first();
    assert.equal(await picker.inputValue(), 'TASK-1');
    await picker.selectOption('TASK-2');
    await submit.click();
    await area.getByText('紐付けを解除', { exact: true }).waitFor();
    await move('list', 'TASK-2');
    await page.locator('#list button[value="TASK-2"] .branch-links').waitFor();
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
    await area.locator('.log-entry').first().waitFor();
    assert.equal(await area.locator('.log-entry').count(), 4);
    assert.equal(await submit.count(), 0);
    assert.deepEqual(readProjects(c), empty);
    assert.deepEqual(gitState(), initial);
    if (process.env.ACH_BRANCH_IMAGES)
      await area.screenshot({ path: join(process.env.ACH_BRANCH_IMAGES, 'no-plan.png') });
  }
  assert.deepEqual(unexpected, []);
});
