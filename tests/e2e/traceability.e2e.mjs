import { updateProjects, readProjects } from '../../app/storage/projects.mjs';
import { browserTest as test } from '../helpers/browser-test.mjs';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { setup } from '../helpers/review.mjs';
import { isolated, serve } from '../helpers/sqlite.mjs';
import {
  caseHistory,
  seed,
  traceApi,
  reviewWriter,
  reviewSequence,
} from '../helpers/traceability.mjs';
import { join } from 'node:path';

test('ナビから要件対応表を開き、狭幅・キーボード・絞り込み・対応編集・再起動を確認', async (t) => {
  const { repo, aux } = isolated(t, setup);
  const { plan } = seed(repo, aux);
  let server = await serve(t, aux);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.setDefaultTimeout(8000);
  const at = (s) => page.locator(s);
  const open = (path) => page.goto(server.url.origin + path + server.url.hash);
  await open('/design');
  const nav = at('#app-nav a[href^="/traceability"]').first();
  await at('#list')
    .getByText(/注文の確定/)
    .first()
    .waitFor();
  await at('#title').fill('保存前の入力');
  let prompted = false;
  page.once('dialog', async (dialog) => {
    prompted = true;
    await dialog.dismiss();
  });
  await nav.click();
  assert.ok(prompted);
  assert.equal(await at('#title').inputValue(), '保存前の入力');
  page.once('dialog', (dialog) => dialog.accept());
  await nav.click();
  await at('#rows tr').nth(1).waitFor();
  assert.equal(await at('#head th').count(), 6);
  for (const width of [1360, 375]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
    if (process.env.ACH_TRACE_SHOTS)
      await page.screenshot({
        path: join(process.env.ACH_TRACE_SHOTS, 'matrix-' + width + '.png'),
        fullPage: true,
      });
  }
  await at('#filter').selectOption('basic');
  assert.equal(await at('#rows tr').count(), 1);
  const basic = at('#rows td').first().locator('button');
  await basic.press('Enter');
  const proof = at('#proof');
  await proof.locator('summary').filter({ hasText: '入力項目' }).press('Enter');
  await proof.getByRole('button', { name: '登録' }).press('Enter');
  await proof.locator('summary').filter({ hasText: '手動' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await at('#rows tr').count(), 0);
  await server.stop();
  server = await serve(t, aux);
  await open('/traceability');
  const linked = at('#rows tr').nth(1).locator('td button').first();
  await linked.click();
  await proof.locator('summary').filter({ hasText: '手動' }).press('Enter');
  await proof.getByText(/住所と郵便番号/).waitFor();
  await proof.getByRole('button', { name: '解除' }).click();
  await proof.getByText(/未紐付け/).waitFor();
  await at('#close').click();
  await at('#plan').selectOption(plan.id);
  await at('#notice')
    .filter({ hasText: /1 \/ 1/ })
    .waitFor();
  assert.equal(await at('#rows tr').count(), 1);
});

test('計画直リンクのレビュー根拠を確認し、全計画への切替を再読込後も維持する', async (t) => {
  const { repo, aux } = isolated(t, setup);
  const { projectId, plan, another, project, c } = seed(repo, aux);
  const server = await serve(t, aux);
  const write = await reviewWriter(traceApi(server), projectId);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
  page.setDefaultTimeout(12000);
  const picker = page.locator('#plan');
  const review = page.locator('#rows tr').first().locator('td button').last();
  await page.goto(
    server.url.origin +
      '/traceability?' +
      new URLSearchParams({ projectId, planId: plan.id }) +
      server.url.hash,
  );
  await review.waitFor();
  assert.equal(await picker.inputValue(), plan.id);
  await reviewSequence(write, plan, project.tasks[0].id, async (state, count, failed) => {
    await page.reload();
    await review.filter({ hasText: state + ' · ' + count }).click();
    const entries = page.locator('#proof details details');
    await entries.first().waitFor();
    assert.equal(await entries.count(), count);
    for (const id of failed) {
      const entry = entries.filter({ hasText: id });
      assert.match(await entry.locator(':scope > summary').innerText(), /失敗/);
      await entry.locator(':scope > summary').press('Enter');
      assert.match(await entry.locator('pre').innerText(), /注文条件が不足/);
    }
    await page.keyboard.press('Escape');
  });
  await write(another.steps[0].id, 'fail');
  await page.reload();
  await review.filter({ hasText: '合格 · 3' }).waitFor();
  await picker.selectOption('');
  await review.filter({ hasText: '失敗 · 4' }).waitFor();
  const url = new URL(page.url());
  assert.equal(url.searchParams.has('planId'), false);
  assert.equal(url.searchParams.get('projectId'), projectId);
  assert.equal(url.hash, server.url.hash);
  await page.reload();
  await review.filter({ hasText: '失敗 · 4' }).waitFor();
  assert.equal(await picker.inputValue(), '');
  await picker.selectOption(another.id);
  await review.filter({ hasText: '失敗 · 1' }).waitFor();
  await page.reload();
  await review.filter({ hasText: '失敗 · 1' }).waitFor();
  assert.equal(await picker.inputValue(), another.id);
  const api = traceApi(server);
  const table = readProjects(c).projects[0].checklists.find((r) => r.purpose === 'review');
  await picker.selectOption(plan.id);
  await review.filter({ hasText: '合格 · 3' }).waitFor();
  for (const action of ['update', 'delete']) {
    await api('inspection', {
      projectId,
      action,
      checklistId: table.id,
      purpose: 'review',
      title: table.title,
      items: [...table.items, { text: '追加観点' }],
    });
    const data = await api('traceability?' + new URLSearchParams({ projectId, planId: plan.id }));
    assert.equal(data.rows[0].cells.review.state, '古い結果');
    await page.reload();
    await review.filter({ hasText: '古い結果 · 3' }).waitFor();
  }
});

test('再生成後のテストは旧履歴を表示し、別案件の実行を検索・判定から外す', async (t) => {
  const { repo, aux } = isolated(t, setup);
  const { projectId, c } = seed(repo, aux);
  let foreignId;
  updateProjects(c, (db) => {
    const p = db.projects[0];
    foreignId = caseHistory(
      p,
      p.documents.find((d) => d.type === 'DESIGN'),
    ).run.id;
  });
  const server = await serve(t, aux);
  const api = traceApi(server);
  const data = await api('traceability?projectId=' + projectId);
  assert.ok(!JSON.stringify(data).includes(foreignId));
  assert.doesNotMatch(JSON.stringify(data), /foreign-only|wrong-case|PROJECT-other/);
  const items = data.rows[0].cells.test.items;
  assert.deepEqual(
    items.slice(-3).map((i) => i.state),
    ['合格', '未実施', '未実施'],
  );
  const wrongId = readProjects(c).projects[0].testCases.at(-2).runs[0].id;
  assert.ok(!JSON.stringify(data).includes(wrongId));
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(server.url.origin + '/traceability' + server.url.hash);
  const button = page.locator('#rows tr').first().locator('td button').nth(3);
  await button.waitFor();
  assert.match(await button.textContent(), /部分 · 6/);
  await button.click();
  const history = page.locator('#proof summary').filter({ hasText: '古い結果' });
  await history.first().waitFor();
  assert.equal(await history.count(), 3);
  const proof = await page.locator('#proof').textContent();
  assert.ok(!proof.includes(foreignId));
  await page.locator('#close').click();
  await page.locator('#search').fill(foreignId);
  assert.equal(await page.locator('#rows tr').count(), 0);
  assert.equal(readProjects(c).projects[0].testCases.at(-1).runs[0].id, foreignId);
});
