import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setup, launch } from '../helpers/review.mjs';

async function fixture(t, initial = { rules: ['旧設定'], custom: { value: 1 } }) {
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
  return { page, root, defaults, initial, post, get, aux, projectId, integrated };
}

test('初期設定の正本と案件既定を分離し、保存失敗後も重複なく再試行する', async (t) => {
  const { page, root, defaults, initial, post, get, aux, projectId, integrated } = await fixture(t);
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

test('資料取得中と詳細JSON送信直前の競合は下書きと他者の初期設定を維持する', async (t) => {
  const { page, root, defaults, initial, post, projectId } = await fixture(t);
  const rule = root.locator('[data-kind=rule]');
  await rule.locator(':scope > summary').click();
  await rule.getByLabel('未指定（自動）').uncheck();
  await rule.locator('textarea').fill('未保存の本文');
  const other = { ...initial, 他者: '保存済み' };
  const change = (next) => post('projects', { action: 'update', id: projectId, defaults: next });
  await page.route(
    '**/api/design?*',
    async (route) => {
      await change(other);
      await route.continue();
    },
    { times: 1 },
  );
  const conflict = () =>
    page.waitForResponse(
      (r) => r.url().includes('/api/projects?expectedProjectId=') && r.status() === 409,
    );
  const response = conflict();
  await root.locator('.primary').click();
  await response;
  await page.locator('#defaults-conflict').waitFor();
  await page.locator('.columns:not([inert])').waitFor();
  assert.deepEqual(await defaults(), other);
  assert.ok(!(await rule.getByLabel('未指定（自動）').isChecked()));
  assert.equal(await rule.locator('textarea').inputValue(), '未保存の本文');
  await page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
  await page.locator('.columns:not([inert])').waitFor();
  await root.locator('.primary').click();
  await page.locator('#message').filter({ hasText: '初期設定が変更' }).waitFor();
  assert.deepEqual(await defaults(), other);
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#reload-defaults').click();
  await page.locator('#advanced summary').click();
  const json = page.locator('[name=defaults]');
  assert.deepEqual(JSON.parse(await json.inputValue()), other);
  const draft = JSON.stringify({ ...other, 編集: '下書き' });
  await json.fill(draft);
  const latest = { ...other, 別の変更: 42 };
  await page.route(
    '**/api/projects?expectedProjectId=*',
    async (route) => {
      await change(latest);
      await route.continue();
    },
    { times: 1 },
  );
  const rejected = conflict();
  await page.locator('#save').click();
  await rejected;
  await page.locator('#defaults-conflict').waitFor();
  assert.equal(await json.inputValue(), draft);
  const again = conflict();
  await page.locator('#save').click();
  await again;
  assert.deepEqual(await defaults(), latest);
  assert.equal(await json.inputValue(), draft);
});

test('参照先なしに戻すと元の表IDを保持し、明示解除だけをnullにする', async (t) => {
  const { root, defaults, page } = await fixture(t, {
    checklistIds: { review: 'CHECKLIST-removed' },
  });
  const area = root.locator('[data-kind=inspection]');
  await area.locator(':scope > summary').click();
  const select = area.getByLabel('レビューの初期観点表');
  assert.equal(await select.inputValue(), 'missing');
  await select.selectOption('none');
  await select.selectOption('missing');
  const save = async () => {
    const done = page.waitForResponse((r) => r.url().includes('expectedDefaultsHash=') && r.ok());
    await root.locator('.primary').click();
    await done;
    await page.locator('.columns:not([inert])').waitFor();
  };
  await save();
  assert.equal((await defaults()).checklistIds.review, 'CHECKLIST-removed');
  await select.selectOption('none');
  await save();
  assert.equal((await defaults()).checklistIds.review, null);
});

test('正本の保存成功後にJSONの502を受けても3種類とも重複作成せず同名に自動紐付けしない', async (t) => {
  const { page, root, get, defaults, initial, projectId, post } = await fixture(t);
  for (const [kind, path, collection, extra] of [
    ['spec', 'design', 'documents', { type: 'SPEC', content: '既存' }],
    [
      'inspection',
      'inspection',
      'checklists',
      { purpose: 'implementation', items: [{ text: '既存' }] },
    ],
    ['rule', 'ai-rules', 'rules', { kind: 'RULE', text: '既存' }],
  ]) {
    const panel = root.locator('[data-kind=' + kind + ']');
    await panel.locator(':scope > summary').click();
    await post(path, { action: 'create', projectId, title: '同じ題名', ...extra });
    await panel.getByLabel('タイトル（必須）').fill('同じ題名');
    await panel.locator('textarea').fill('追加する本文');
    let actual;
    await page.route(
      '**/api/' + path + '*',
      async (route) => {
        actual = (await route.fetch()).status();
        await route.fulfill({ status: 502, json: { error: '模擬応答喪失' } });
      },
      { times: 1 },
    );
    const submit = panel.locator('form > button');
    await submit.click();
    await panel.getByText(/作成結果が不明/).waitFor();
    assert.equal(actual, 200);
    assert.ok(await submit.isDisabled());
    await panel.locator('form').evaluate((form) => form.requestSubmit());
    await page.locator('.columns:not([inert])').waitFor();
    assert.equal((await get(path + '?projectId=' + projectId))[collection].length, 2);
  }
  page.once('dialog', (dialog) => dialog.accept());
  await root.getByText('資料を再取得', { exact: true }).click();
  await root.locator('[data-kind=rule]').waitFor();
  assert.equal(await root.locator('[data-kind=rule] input:checked').count(), 1);
  assert.equal(await root.locator('[data-kind=spec] input:checked').count(), 0);
  assert.equal(await root.getByLabel('実装の初期観点表').inputValue(), '');
  await root.locator('.primary').click();
  await root.getByText('初期設定を保存しました。', { exact: true }).waitFor();
  assert.deepEqual(await defaults(), initial);
});
