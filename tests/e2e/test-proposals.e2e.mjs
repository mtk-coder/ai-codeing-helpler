import { browserTest as test } from '../helpers/browser-test.mjs';
import { reviewWorkspace, reviewPage } from '../helpers/review-browser.mjs';
import { updateProjects, readProjects } from '../../app/storage/projects.mjs';
import assert from 'node:assert/strict';

test('テスト候補を実HTTPで照合し、選んだケースだけを未実施で登録する', async (t) => {
  const { repo, registry, launch } = reviewWorkspace(t);
  const projectId = 'PROJECT-a';
  const specIds = ['SPEC-a'];
  const documents = [
    {
      type: 'SPEC',
      title: '数量仕様',
      id: 'SPEC-a',
      specIds,
      sourceIds: [],
      content: '整数範囲：1〜10\n正常系：保存\n異常系：拒否\n境界値：保存',
    },
    {
      type: 'DESIGN',
      title: '編集画面',
      id: 'DESIGN-a',
      specIds,
      sourceIds: specIds,
      content: '前提条件：ログイン済み\n手順：数量を保存',
    },
  ];
  const table = {
    id: 'CHECKLIST-a',
    title: '検証',
    purpose: 'test',
    items: [{ id: 'ITEM-a', text: '入力検証' }],
  };
  updateProjects(registry, (db) => {
    db.activeProjectId = projectId;
    db.projects.push({
      id: projectId,
      name: '合成案件',
      directory: repo,
      documents,
      checklists: [table],
      links: [],
      records: [
        ...documents.map(({ id, title }) => ({ id, title, specIds })),
        { id: 'CHANGE-a', title: '変更案', specIds },
        { id: table.id, title: table.title, specIds: [] },
      ],
    });
  });
  const { url, request } = await launch();
  const page = await reviewPage(t);
  page.setDefaultTimeout(8000);
  const writes = [];
  page.on('request', (req) => {
    if (req.method() === 'POST') writes.push(new URL(req.url()).pathname);
  });
  await page.goto(url.origin + '/testing?step=test' + url.hash);
  await page.locator('#preview').click();
  const choices = page.locator('#candidates input');
  await choices.first().waitFor();
  assert.equal(await choices.count(), 5);
  assert.match(await page.locator('#evidence').innerText(), /SPEC-a・1行目/);
  const current = () => readProjects(registry).projects[0];
  assert.equal(current().testCases?.length ?? 0, 0);
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
  }
  await choices.nth(1).check();
  const confirm = page.locator('#register [name=confirmed]');
  await confirm.check();
  await choices.nth(2).check();
  assert.equal(await confirm.isChecked(), false);
  await choices.nth(2).uncheck();
  await confirm.check();
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/testing/register'));
  await page.locator('#register button').click();
  const payload = (await sent).postDataJSON();
  await page.locator('.case').waitFor();
  assert.deepEqual(writes, ['/api/testing/generate_test_cases', '/api/testing/register']);
  const [row] = current().testCases;
  assert.equal(row.status, 'pending');
  assert.deepEqual(row.runs, []);
  assert.equal(row.input, 11);
  assert.equal(row.expected, '拒否');
  const register = (patch) => request('/api/testing/register', { ...payload, ...patch });
  assert.equal((await register({ confirmed: false })).status, 409);
  assert.equal((await register({ projectId: 'PROJECT-b' })).status, 409);
  assert.equal((await register({})).status, 200);
  assert.equal(current().testCases.length, 1);
  assert.equal(
    (await request('/api/testing/record', { projectId, caseId: row.id, actual: '拒否' })).status,
    200,
  );
  assert.equal(current().testCases[0].runs.length, 1);
  updateProjects(registry, (db) => {
    db.projects[0].documents[0].content += '\n更新';
  });
  assert.equal((await register({})).status, 409);
  const list = await (await request('/api/testing?projectId=' + projectId)).json();
  assert.equal(list.cases[0].needsReview, true);
  updateProjects(registry, (db) => {
    db.projects[0].toolSettings = { revision: 1, disabled: ['generate_test_cases'], tests: [] };
  });
  assert.equal((await request('/api/testing/generate_test_cases', payload)).status, 409);
  assert.equal((await register({})).status, 409);
});
