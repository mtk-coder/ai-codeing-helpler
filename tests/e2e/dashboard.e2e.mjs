import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage, taskRecords } from '../helpers/review-browser.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';

test('案件の工程、試験差分・未試験・次の作業へのリンクと遅延応答を両幅で確認', async (t) => {
  const { repo, aux, registry, launch } = reviewWorkspace(t);
  const projectId = 'PROJECT-a';
  const tasks = ['done', 'pending', 'awaiting_approval'].map((status, i) => ({
    id: 'TASK-' + i,
    title: ['入力欄を追加', '保存処理を実装', '一覧を確認'][i],
    status,
    stepId: null,
    planId: 'PLAN-1',
    dependsOn: i ? ['TASK-0'] : [],
    specIds: [],
  }));
  const changeId = 'CHANGE-a',
    designId = 'DESIGN-a',
    checklistId = 'CHECKLIST-a',
    itemId = 'ITEM-a';
  const docs = [
    { id: 'SPEC-a', title: '保存仕様', type: 'SPEC', specIds: ['SPEC-a'], content: '保存' },
    { id: designId, title: '保存設計', type: 'DESIGN', specIds: ['SPEC-a'], content: '保存' },
  ];
  updateProjects(registry, (db) => {
    db.activeProjectId = projectId;
    const data = taskRecords(tasks);
    data.records.push(
      ...docs,
      { id: changeId, title: '入力欄', specIds: ['SPEC-a'] },
      { id: checklistId, title: '保存試験', specIds: [] },
    );
    db.projects.push(
      {
        id: projectId,
        name: '注文管理',
        directory: repo,
        ...data,
        documents: docs,
        checklists: [
          {
            id: checklistId,
            purpose: 'test',
            title: '保存試験',
            items: [{ id: itemId, text: '保存回数' }],
          },
        ],
      },
      { id: 'PROJECT-b', name: '空の案件', directory: aux, records: [], links: [] },
    );
  });
  const { url, request } = await launch();
  const api = async (path, body) => {
    const response = await request('/api/' + path, body);
    assert.equal(response.status, 200);
    return response.json();
  };
  const { cases } = await api('testing/generate', {
    projectId,
    changeId,
    designId,
    selectedItems: [{ checklistId, itemId }],
    scenarios: ['空欄の保存', '二重送信'].map((title) => ({
      title,
      itemId,
      precondition: '入力済み',
      steps: ['保存'],
      input: 1,
      expected: 1,
      kinds: ['unit'],
    })),
  });
  await api('testing/record', { projectId, caseId: cases[1].id, actual: 2 });
  const page = await reviewPage(t);
  page.setDefaultTimeout(10000);
  for (const width of [1366, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url.href);
    await page.locator('.next-work a').waitFor();
    assert.ok(await page.locator('html').evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.match(await page.locator('.next-work').innerText(), /先行1件はすべて完了/);
    if (process.env.ACH_DASHBOARD_SHOTS)
      await page.screenshot({
        path: process.env.ACH_DASHBOARD_SHOTS + '-' + width + '.png',
        fullPage: true,
      });
    await page.locator('.next-work a').click();
    await page.locator('#implement[href*="taskId=TASK-1"]').waitFor();
    for (const [i, label] of ['未試験', '試験結果の不一致'].entries()) {
      await page.goto(url.href);
      const gap = page.locator('.test-gaps details').filter({ hasText: label });
      await gap.waitFor();
      assert.match(await gap.locator('summary').innerText(), /1件/);
      // 前の幅で開いた状態は、同じタブでは保たれる。
      if (!(await gap.evaluate((el) => el.open))) await gap.locator('summary').click();
      await gap.locator('a').click();
      const card = page.locator('#cases .case[open]');
      await card.waitFor();
      assert.ok((await card.locator(':scope > .meta').innerText()).includes(cases[i].id));
      assert.equal(new URL(page.url()).hash, url.hash);
    }
  }
  const review = { projectId, purpose: 'review', title: '変更の確認' };
  const inspect = (action, data) => api('inspection', { ...review, action, ...data });
  const table = await inspect('create', { items: [{ text: '入力欄を確認' }] });
  const { targets } = await api('inspection?projectId=' + projectId);
  const run = await inspect('select', {
    checklistId: table.id,
    targetId: changeId,
    targetHash: targets.find((row) => row.id === changeId).hash,
  });
  await inspect('record', {
    inspectionId: run.id,
    itemId: table.items[0].id,
    status: 'pass',
    location: '画面',
    reason: '表示あり',
  });
  const progress = async () => (await api('implementation?dashboard')).dashboard;
  const counts = [(await progress()).review];
  await inspect('update', {
    checklistId: table.id,
    items: [...table.items, { text: '送信を確認' }],
  });
  counts.push((await progress()).review);
  await inspect('delete', { checklistId: table.id });
  counts.push((await progress()).review);
  await api('testing/record', { projectId, caseId: cases[0].id, actual: 1 });
  updateProjects(registry, (db) => {
    const project = db.projects[0];
    project.testCases[0].runs[0].projectId = 'PROJECT-b';
    project.testCases[1].runs[0].caseId = cases[0].id;
    project.inspections.push({ ...run, id: 'INSPECTION-other', projectId: 'PROJECT-b' });
  });
  const result = await progress();
  await page.goto(url.href);
  await page.locator('.stage-counts').waitFor();
  assert.deepEqual(counts, [
    [1, 1],
    [0, 1],
    [0, 1],
  ]);
  assert.deepEqual(result.review, [0, 1]);
  assert.equal(result.tests.passed, 0);
  assert.equal(result.tests.unknown.length, 2);
  const stages = page.locator('.stage-counts');
  assert.equal(await stages.getByText('0 / 1').count(), 1);
  assert.equal(await stages.getByText('0 / 2').count(), 1);
  assert.match(await page.locator('.test-gaps summary').innerText(), /^未確認\s*2件$/);
  const config = await api('implementation/tools');
  await api('implementation/tools', { ...config, disabled: ['suggest_next_task'] });
  await page.reload();
  await page.getByText('提案はオフです').waitFor();
  assert.equal(await page.locator('.next-work a').count(), 0);
  const hold = Promise.withResolvers();
  await page.route(
    '**/api/implementation?dashboard',
    async (route) => {
      const response = await route.fetch();
      hold.resolve(() => route.fulfill({ response }));
    },
    { times: 1 },
  );
  await page.reload();
  const release = await hold.promise;
  await page.locator('#app-project').selectOption('PROJECT-b');
  await page.getByText(/試験ケース未登録/).waitFor();
  await release();
  await page.waitForLoadState('networkidle');
  assert.match(await page.locator('.next-work').innerText(), /候補なし/);
  assert.doesNotMatch(
    await page.locator('.home').innerText(),
    /保存処理を実装|提案はオフ|二重送信/,
  );
});
