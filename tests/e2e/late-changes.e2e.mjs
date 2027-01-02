import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { reviewPage, reviewWorkspace, taskRecords } from '../helpers/review-browser.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { digest } from '../../app/core/patch.mjs';

async function open(t) {
  const { repo, registry, launch } = reviewWorkspace(t);
  const projectId = 'PROJECT-a';
  const specIds = ['SPEC-a'];
  const documents = [
    { id: 'SPEC-a', type: 'SPEC', title: '受付の仕様', content: '氏名は必須', specIds, sourceIds: [] },
    {
      id: 'DESIGN-a',
      type: 'DESIGN',
      title: '受付画面の設計',
      content: '氏名欄を置く',
      specIds,
      sourceIds: specIds,
    },
  ];
  const plan = { id: 'PLAN-a', title: '計画', specIds, sourceIds: ['DESIGN-a'], steps: [] };
  const task = { id: 'TASK-a', title: '保存', planId: plan.id, specIds, status: 'done', dependsOn: [] };
  const change = {
    id: 'CHANGE-a',
    title: '保存処理',
    taskId: task.id,
    planId: plan.id,
    specIds,
    status: 'proposed',
    patch: 'synthetic',
    digest: digest('synthetic'),
    approvals: [],
    blocks: [],
  };
  const { records, ...work } = taskRecords([task], [plan]);
  updateProjects(registry, (db) => {
    db.activeProjectId = projectId;
    db.projects.push({
      id: projectId,
      name: '合成案件',
      directory: repo,
      documents,
      ...work,
      records: [
        ...documents.map(({ id, title }) => ({ id, title, specIds })),
        ...records,
        change,
      ],
    });
  });
  const { url, request } = await launch();
  const post = async (path, body) => {
    const response = await request('/api/' + path, { projectId, ...body });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  const table = async (purpose) =>
    post('inspection', { action: 'create', title: '観点', purpose, items: [{ text: '権限' }] });
  const start = async ({ id: checklistId, purpose }) => {
    const { targets } = await (await request('/api/inspection')).json();
    const targetHash = targets.find((row) => row.id === change.id).hash;
    return post('inspection', { action: 'select', purpose, checklistId, targetId: change.id, targetHash });
  };
  const judge = (run, status) =>
    post('inspection', {
      action: 'record',
      inspectionId: run.id,
      itemId: run.items[0].id,
      status,
      location: 'save.js 3行目',
      reason: '確認した',
    });
  const edit = (content) => post('design', { ...documents[1], action: 'update', content });
  const page = await reviewPage(t);
  page.setDefaultTimeout(10000);
  const go = (path) => page.goto(url.origin + path + url.hash);
  const gate = async (counts) => {
    await go('/tasks?view=list');
    // 計画とタスクを読み終えるまでは、工程確認の結果が消される。
    await page.getByText('完了 1 / 1 件').waitFor();
    await page.locator('#check-phase').press('Enter');
    await page.locator('#phase-results summary', { hasText: counts }).press('Enter');
  };
  const shot = (name) =>
    process.env.LATE_SHOTS &&
    page.screenshot({
      path: join(process.env.LATE_SHOTS, name + '-' + page.viewportSize().width + '.png'),
      fullPage: true,
    });
  const fits = async () =>
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
  return { page, go, gate, fits, shot, table, start, judge, edit };
}
const opened = '#history section[aria-current] details[open]';

test('適合の後に以前の記録へ付けた不適合を、工程確認から開いて改められる', async (t) => {
  const { page, gate, fits, shot, table, start, judge } = await open(t);
  const rows = page.locator('#phase-results li');
  for (const [width, purpose, name] of [
    [1280, 'security', 'セキュリティ'],
    [360, 'review', 'レビュー'],
  ]) {
    await page.setViewportSize({ width, height: 800 });
    const list = await table(purpose);
    const first = await start(list);
    await judge(await start(list), 'pass');
    await judge(first, 'fail');
    await gate(new RegExp(name + '\\s失敗 1件'));
    const row = rows.filter({ hasText: '適合の後に以前の記録へ不適合' });
    await row.waitFor();
    await fits();
    await shot('gate-late-' + purpose);
    await row.getByRole('link', { name: '確認履歴で確認' }).press('Enter');
    const note = page.locator('#history-note');
    await note.getByText('不適合あり 1件').waitFor();
    await shot('history-late-' + purpose);
    const record = page.locator(opened);
    await record.getByText('記録 ' + first.id).waitFor();
    const form = record.locator('form');
    assert.equal(await form.locator('select').inputValue(), 'fail');
    await form.locator('select').selectOption('pass');
    await form.getByRole('button', { name: '結果を保存' }).press('Enter');
    await form.getByText('保存しました。').waitFor();
    assert.equal(await note.textContent(), '');
    await gate(new RegExp(name + '.*確認済み 1件'));
    assert.equal(await row.count(), 0);
  }
});

test('確認後に変わった設計書を示し、確認し直すと解消する', async (t) => {
  const { page, go, gate, fits, shot, table, start, judge, edit } = await open(t);
  const list = await table('review');
  await judge(await start(list), 'pass');
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await edit('氏名欄と電話欄を置く ' + width);
    await go('/traceability');
    await page.getByRole('button', { name: /受付の仕様 レビュー 要再確認/ }).click();
    await page.locator('#proof summary', { hasText: '要再確認' }).first().click();
    await page
      .locator('#proof details[open] > p', { hasText: '関係する設計資料の本文が変わりました' })
      .first()
      .waitFor();
    await fits();
    await shot('trace-materials');
    await gate(/レビュー\s要再確認 1件/);
    await shot('gate-materials');
    await page
      .locator('#phase-results li', { hasText: '資料が変更。再確認：設計書「受付画面の設計」' })
      .getByRole('link', { name: '確認履歴で確認' })
      .press('Enter');
    const record = page.locator(opened);
    await record.getByText('関係する設計資料が変わったため、この記録は読み取り専用です。').waitFor();
    const link = record.getByRole('link', { name: '設計書「受付画面の設計」' });
    assert.match(await link.getAttribute('href'), /^\/design\?view=documents&document=DESIGN-a#/);
    assert.ok(await record.locator('form select').isDisabled());
    await fits();
    await shot('history-materials');
    await record.getByRole('button', { name: '再確認用に表と対象を選択' }).press('Enter');
    await page.locator('#start:enabled').press('Enter');
    const form = page.locator('#history form').first();
    await form.locator('select:enabled').selectOption('pass');
    await form.locator('input').fill('save.js 3行目');
    await form.locator('textarea').fill('設計の変更を見て確認した');
    // 確認の途中で資料が変わったら保存せず、スクロールしなくても見える場所に理由を示す。
    if (width === 360) {
      await edit('途中で変わった設計');
      await form.getByRole('button', { name: '結果を保存' }).press('Enter');
      const message = page.locator('#message', { hasText: '設計資料が変更されました' });
      await message.waitFor();
      const { y, height } = await message.boundingBox();
      assert.ok(y >= 0 && y + height <= 800, '理由が画面の中に見える');
      await judge(await start(list), 'pass');
    } else {
      await form.getByRole('button', { name: '結果を保存' }).press('Enter');
      await form.getByText('保存しました。').waitFor();
    }
    await gate(/レビュー\s確認済み 1件/);
  }
});
