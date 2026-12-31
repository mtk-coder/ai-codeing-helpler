import { createHash } from 'node:crypto';
import { browserTest as test } from '../helpers/browser-test.mjs';
import { reviewWorkspace, reviewPage } from '../helpers/review-browser.mjs';
import { updateProjects, readProjects } from '../../app/storage/projects.mjs';
import assert from 'node:assert/strict';

async function workspace(t, extra = '') {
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
      content: '前提条件：ログイン済み\n手順：数量を保存' + extra,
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
  return { registry, projectId, ...(await launch()) };
}

test('テスト候補を実HTTPで照合し、選んだケースだけを未実施で登録する', async (t) => {
  const { url, request, registry, projectId } = await workspace(t);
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

// 0007505 の保存形式。現行の生成・照合処理に依存せず、合成資料から旧候補を組み立てる。
function legacyNormal(project) {
  const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const [spec, design] = project.documents;
  const change = project.records.find((r) => r.id === 'CHANGE-a');
  const item = { id: 'ITEM-a', text: '入力検証', checklistId: 'CHECKLIST-a' };
  const row = {
    kind: 'unit',
    itemId: item.id,
    point: item.text,
    title: '正常系 · 入力検証（仕様を満たす値）',
    precondition: 'ログイン済み',
    input: '999',
    steps: [
      '仕様を満たす値を用意する（999）',
      '操作：数量を保存',
      '結果を照合する（保存）',
      '入力検証 を確認する',
    ],
    expected: '保存',
    status: 'pending',
    runs: [],
  };
  const sources = [spec, design].flatMap(({ id, title, content }) =>
    content.split('\n').map((text, i) => ({ id, title, line: i + 1, text })),
  );
  const proposal = { category: '正常系', sources, specVersion: hash([spec]), incomplete: false };
  const version = hash([project.id, change.id, [spec, design], item, row.kind]);
  const identity = hash([version, row, proposal]);
  row.proposal = {
    ...proposal,
    identity,
    key: hash([identity, change, project.toolSettings?.revision]),
  };
  row.conditionsHash = hash([
    row.kind,
    item.checklistId,
    item.id,
    row.point,
    row.precondition,
    row.input,
    row.steps,
    row.expected,
    [spec.id],
    row.proposal,
  ]);
  return row;
}

test('矛盾した範囲を明示入力で回避できず、旧版の成功は履歴にのみ残る', async (t) => {
  const { url, request, registry, projectId } = await workspace(
    t,
    '\n整数範囲：20〜30\n正常系入力：999',
  );
  const page = await reviewPage(t);
  await page.goto(url.origin + '/testing?step=test' + url.hash);
  await page.locator('#preview').click();
  const choices = page.locator('#candidates input');
  await choices.first().waitFor();
  assert.equal(await choices.count(), 3);
  assert.match(await page.locator('#candidates').innerText(), /整数範囲.*矛盾/);
  await choices.first().check();
  await page.locator('#register [name=confirmed]').check();
  const sent = page.waitForResponse((r) => r.url().endsWith('/api/testing/register'));
  await page.locator('#register button').click();
  const response = await sent;
  assert.equal(response.status(), 200);
  const [row] = (await response.json()).cases;
  assert.equal(row.proposal.incomplete, true);
  await page.locator('.case').waitFor();
  assert.match(await page.locator('.case').innerText(), /整数範囲.*矛盾/);
  assert.equal(await page.locator('.case [name=actual]').count(), 0);
  const record = () =>
    request('/api/testing/record', { projectId, caseId: row.id, actual: '保存' });
  assert.equal((await record()).status, 409);
  const saved = () => readProjects(registry).projects[0].testCases[0];
  assert.deepEqual(saved().runs, []);
  const legacy = legacyNormal(readProjects(registry).projects[0]);
  const replay = await request('/api/testing/register', {
    ...response.request().postDataJSON(),
    selected: [legacy.proposal.key],
  });
  assert.equal(replay.status, 409);
  updateProjects(registry, (db) => {
    const project = db.projects[0];
    const old = Object.assign(project.testCases[0], legacy);
    old.status = 'passed';
    old.runs.push({
      id: 'RUN-old',
      actual: '保存',
      status: 'passed',
      diff: [],
      executedAt: '2026-01-01T00:00:00Z',
    });
    project.records.push({
      id: 'RUN-old',
      title: '旧実行',
      caseId: row.id,
      historical: true,
      specIds: row.specIds,
    });
    project.links.push({ fromId: 'RUN-old', toId: row.id, relation: 'executes' });
  });
  const before = saved();
  const list = await (await request('/api/testing?projectId=' + projectId)).json();
  const [old] = list.cases;
  assert.equal(old.needsReview, true);
  assert.equal(old.status, 'pending');
  assert.equal(old.proposal.incomplete, true);
  assert.match(old.proposal.reason, /整数範囲.*矛盾/);
  assert.deepEqual(old.runs, before.runs);
  const rejected = await record();
  assert.equal(rejected.status, 409);
  assert.match((await rejected.json()).error, /整数範囲.*矛盾/);
  assert.deepEqual(saved(), before);
  await page.reload();
  await page.locator('.case summary').click();
  assert.match(await page.locator('.case').innerText(), /整数範囲.*矛盾/);
  assert.match(await page.locator('.runs').innerText(), /成功/);
  assert.equal(await page.locator('.case [name=actual]').count(), 0);
});
