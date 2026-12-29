import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setup, launch } from '../helpers/review.mjs';

test('初期設定の正本と案件既定を分離し、保存失敗後も重複なく再試行する', async (t) => {
  const { repo, aux } = setup(t);
  const { url, request } = await launch(t, repo);
  const post = async (path, data) =>
    (
      await request('/api/' + path, {
        method: 'POST',
        headers: { Origin: url.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    ).json();
  const initial = { rules: ['旧設定'], custom: { value: 1 } };
  const projectId = (
    await post('projects', { action: 'create', name: '合成', directory: repo, defaults: initial })
  ).activeProjectId;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
  page.setDefaultTimeout(20000);
  const path = '/static/pages/projects/setup.js';
  const integrated = (await request(path)).ok;
  if (!integrated) {
    // 配信PRが未導入でも実際のモジュールを使って既存APIを検証する。
    await page.route('**' + path, (route) =>
      route.fulfill({
        path: fileURLToPath(new URL('../../front/pages/projects/setup.js', import.meta.url)),
        contentType: 'text/javascript',
      }),
    );
  }
  await page.goto(url.origin + '/projects' + url.hash);
  const root = page.locator('#setup');
  const get = async (endpoint) => (await request('/api/' + endpoint)).json();
  const defaults = async () => (await get('projects')).projects[0].defaults;
  const save = async () => {
    await root.getByText('初期設定を保存', { exact: true }).click();
    await root.getByText('初期設定を保存しました。', { exact: true }).waitFor();
    await page.locator('.columns:not([inert])').waitFor();
  };
  const workbook = new URL('../helpers/workbook.mjs', import.meta.url);
  for (const [kind, title] of [
    ['spec', '仕様書'],
    ['inspection', '観点表'],
    ['rule', '規約'],
  ]) {
    const area = root.locator('[data-kind=' + kind + ']');
    await area.locator(':scope > summary').click();
    const draft = area.locator('textarea');
    if (integrated && existsSync(workbook)) {
      const { excel } = await import(workbook.href);
      for (const [name, buffer, expected] of [
        ['日本語.md', Buffer.from('# 要件'), '# 要件'],
        [
          '一覧.xlsx',
          await excel({ 'xl/sharedStrings.xml': '<sst><si><t>確認事項</t></si></sst>' }),
          '確認事項\t\t[数式]',
        ],
      ]) {
        await draft.fill('編集中');
        await area
          .locator('input[type=file]')
          .setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
        await area.getByText('原本を添付', { exact: true }).click();
        await area
          .locator('fieldset > div > div')
          .filter({ hasText: name })
          .getByText('プレビュー', { exact: true })
          .last()
          .click();
        await area.locator('fieldset:enabled').waitFor();
        if (name.endsWith('xlsx'))
          await area.getByLabel('表示・取込シート').selectOption({ label: '明細' });
        for (const accept of [false, true]) {
          page.once('dialog', (dialog) => (accept ? dialog.accept() : dialog.dismiss()));
          await area.getByText('下書きに取り込む', { exact: true }).click();
          await area.locator('fieldset:enabled').waitFor();
          assert.equal(await draft.inputValue(), accept ? expected : '編集中');
        }
      }
    }
    await area.getByLabel('タイトル（必須）').fill(title + 'の例');
    await draft.fill('入力必須\n空白を拒否');
    await area.getByText(title + 'を作成', { exact: true }).click();
    await area.getByText(/作成済み。下の/).waitFor();
    await page.locator('.columns:not([inert])').waitFor();
  }
  assert.deepEqual(await defaults(), initial);
  const inspection = root.locator('[data-kind=inspection]');
  await inspection.getByLabel('レビューの初期観点表').selectOption('none');
  await page.route(
    '**/api/projects?expectedProjectId=*',
    (route) => route.fulfill({ status: 409, json: { error: '模擬失敗' } }),
    { times: 1 },
  );
  await root.getByText('初期設定を保存', { exact: true }).click();
  await root.getByText(/模擬失敗/).waitFor();
  await save();
  const docs = (await get('design?projectId=' + projectId)).documents;
  const tables = (await get('inspection')).checklists;
  const rules = (await get('ai-rules')).rules;
  assert.deepEqual([docs.length, tables.length, rules.length], [1, 1, 1]);
  assert.deepEqual(
    tables[0].items.map((item) => item.text),
    ['入力必須', '空白を拒否'],
  );
  assert.deepEqual(await defaults(), {
    ...initial,
    specIds: [docs[0].id],
    checklistIds: { implementation: tables[0].id, review: null },
    ruleIds: [rules[0].id],
  });
  const plan = await post('design', {
    projectId,
    action: 'plan',
    title: '計画',
    sourceIds: [docs[0].id],
    steps: [{ title: '実装' }],
  });
  await post('tasks', { projectId, action: 'generate', planId: plan.id });
  const { taskChecklists } = await get('inspection?projectId=' + projectId);
  if (taskChecklists) {
    const selected = taskChecklists.find((row) => row.purpose === 'implementation');
    assert.equal(selected.checklistId, tables[0].id);
    assert.match(selected.reason, /案件の既定/);
  }
  await page.reload();
  await inspection.locator(':scope > summary').click();
  assert.equal(await inspection.getByLabel('レビューの初期観点表').inputValue(), 'none');
  await inspection.getByLabel('レビューの初期観点表').selectOption('');
  const rule = root.locator('[data-kind=rule]');
  await rule.locator(':scope > summary').click();
  await rule.getByLabel(/規約の例/).uncheck();
  await save();
  assert.deepEqual((await defaults()).ruleIds, []);
  assert.ok(!('review' in (await defaults()).checklistIds));
  await rule.getByLabel('未指定（自動）').check();
  await save();
  assert.ok(!('ruleIds' in (await defaults())));
  const other = await post('projects', { action: 'create', name: '別案件', directory: aux });
  await root.getByText('初期設定を保存', { exact: true }).click();
  await page.locator('#identity').getByText(other.activeProjectId).waitFor();
  assert.deepEqual((await get('projects')).projects[1].defaults, {});
});
