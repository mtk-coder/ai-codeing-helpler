import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { setup } from '../helpers/review.mjs';
import { isolated, serve } from '../helpers/sqlite.mjs';
import { reviewPage, reviewWorkspace } from '../helpers/review-browser.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { digest } from '../../app/core/patch.mjs';

test('工程確認は計画なしでも不足と解消先を表示し、オフなら根拠を表示しない', async (t) => {
  const { repo, aux } = isolated(t, setup);
  const srv = await serve(t, aux);
  assert.equal(
    (await srv.request('/api/projects', { action: 'create', directory: repo, name: '工程試験' }))
      .status,
    200,
  );
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const open = () => page.goto(srv.url.origin + '/tasks?view=list' + srv.url.hash);
  await open();
  const results = page.locator('#phase-results');
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await page.locator('#check-phase').click();
    await results.getByText(/仕様.*不足/).waitFor();
    await results.locator('summary').first().click();
    assert.ok(
      (await results.locator('details > a').first().getAttribute('href')).startsWith(
        '/design?view=documents#',
      ),
    );
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
  }
  await page.goto(srv.url.origin + '/settings?view=tools' + srv.url.hash);
  await page.locator('input[value="check_phase_gate"]').uncheck();
  await page.locator('#save-tools').click();
  await page
    .locator('#tool-status')
    .getByText(/保存しました/)
    .waitFor();
  await open();
  await page.locator('#check-phase').click();
  await results.getByText('Tool設定').waitFor();
  assert.equal(await results.locator('details').count(), 0);
});

test('人のセキュリティ確認を工程確認から始め、自動検査とは別の根拠として示す', async (t) => {
  const { repo, registry, launch } = reviewWorkspace(t);
  const change = {
    id: 'CHANGE-a',
    title: '保存処理',
    specIds: [],
    status: 'proposed',
    patch: 'synthetic',
    digest: digest('synthetic'),
    approvals: [],
  };
  updateProjects(registry, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects.push({
      id: 'PROJECT-a',
      name: '合成案件',
      directory: repo,
      // 変更案より前に別の対象があっても、指定した変更案を選ぶ。
      records: [{ id: 'NOTE-a', title: '別の対象', specIds: [] }, change],
      links: [],
    });
  });
  const { url, request } = await launch();
  const response = await request('/api/inspection', {
    action: 'create',
    projectId: 'PROJECT-a',
    title: '安全の確認',
    purpose: 'security',
    items: [{ text: '権限の確認' }],
  });
  assert.equal(response.status, 200);
  const page = await reviewPage(t);
  page.setDefaultTimeout(10000);
  const rows = page.locator('#phase-results li');
  const gate = async (counts) => {
    await page.goto(url.origin + '/tasks?view=list' + url.hash);
    await page.locator('#check-phase').click();
    await page.locator('#phase-results summary', { hasText: counts }).press('Enter');
    await rows.filter({ hasText: '自動検査の履歴なし' }).waitFor();
  };
  for (const [width, status, counts, reason] of [
    [1280, 'fail', /セキュリティ\s失敗 1件、不足 1件/, '人の確認：不合格項目あり'],
    [360, 'pass', /セキュリティ\s不足 1件、確認済み 1件/, '人の確認：全項目合格'],
  ]) {
    await page.setViewportSize({ width, height: 800 });
    if (status === 'fail') {
      await gate(/セキュリティ\s不足 1件、未確認 1件/);
      await page.getByRole('link', { name: '観点表で確認' }).click();
      await page.locator('#start:enabled').waitFor();
      assert.equal(await page.locator('#purpose').inputValue(), 'security');
      assert.equal(await page.locator('#target').inputValue(), change.id);
      await page.locator('#start').press('Enter');
    } else {
      // 判定の誤りは、確認履歴で理由とともに改められる。
      await page.getByRole('link', { name: '確認履歴で確認' }).click();
    }
    const form = page.locator('#history form').first();
    await form.locator('select').selectOption(status);
    await form.locator('input').fill('save.js 3行目');
    await form.locator('textarea').fill('権限を確認した');
    await form.getByRole('button', { name: '結果を保存' }).press('Enter');
    await form.getByText('保存しました。').waitFor();
    await gate(counts);
    await rows.filter({ hasText: reason }).waitFor();
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
  }
  await page.goto(
    url.origin + '/inspection?view=check&purpose=security&targetId=CHANGE-gone' + url.hash,
  );
  await page.locator('#message', { hasText: '指定された確認対象が見つかりません' }).waitFor();
  assert.ok(await page.locator('#start').isDisabled());
});
