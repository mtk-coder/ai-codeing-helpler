import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage } from '../helpers/review-browser.mjs';

async function open(t) {
  const { repo, launch } = reviewWorkspace(t);
  const { url, request } = await launch();
  const post = async (path, data) => {
    const response = await request('/api/' + path, data);
    assert.equal(response.status, 200);
    return response.json();
  };
  const { activeProjectId: projectId } = await post('projects', {
    action: 'create',
    directory: repo,
    name: '合成案件',
  });
  const save = (body) => post('design', { projectId, ...body });
  const page = await reviewPage(t);
  page.setDefaultTimeout(10000);
  const go = (path) => page.goto(url.origin + path + url.hash);
  const fits = async () =>
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
  return { page, save, post, projectId, go, fits };
}

const spec = { action: 'create', type: 'SPEC', title: '受付', content: '氏名は任意' };

test('仕様を変えた設計書を工程確認から見直し、差分を見て確認済みに戻す', async (t) => {
  const { page, save, go, fits } = await open(t);
  const { id } = await save(spec);
  const panel = page.locator('#design-check');
  const row = page.locator('#list > div', { hasText: '受付画面' });
  // 画面で登録した設計書は、表示していた仕様の版で確認したものになる。
  await go('/design?view=documents');
  await page.locator('#add').click();
  await page.locator('#type').selectOption('DESIGN');
  await page.locator('#title').fill('受付画面');
  await page.locator('#content').fill('氏名欄を置く');
  await page.locator('#choices input').check();
  await page.locator('#save').click();
  await panel.getByText('確認済み', { exact: true }).waitFor();
  assert.equal(await panel.getByRole('button').count(), 0);

  for (const [width, content] of [
    [1280, '氏名は必須'],
    [360, '氏名は必須\n電話は任意'],
  ]) {
    await page.setViewportSize({ width, height: 800 });
    await go('/design?view=documents&document=' + id);
    await page.locator('#content').fill(content);
    await page.locator('#save').click();
    await page.locator('#status', { hasText: '1件が要再確認です' }).waitFor();
    await row.getByText('要再確認').waitFor();

    // 要件対応表からも同じ設計書を開ける。
    await go('/traceability');
    await page.getByRole('button', { name: /受付 基本設計 要再確認/ }).click();
    await page.locator('#proof summary', { hasText: '受付画面' }).click();
    assert.match(
      await page.getByRole('link', { name: '設計書を開いて見直す' }).getAttribute('href'),
      /^\/design\?view=documents&document=DESIGN-/,
    );
    await fits();

    await go('/tasks?view=list');
    await page.locator('#check-phase').click();
    await page.locator('#phase-results summary', { hasText: /設計\s要再確認 1件/ }).click();
    await page.getByRole('link', { name: '変更内容を見て見直す' }).click();
    await panel.getByText('要再確認', { exact: true }).waitFor();
    await fits();

    // ここからはキーボードだけで進める。
    await panel.getByRole('button', { name: '変更内容を見る' }).press('Enter');
    await page.locator('.revision-lines', { hasText: content.split('\n').at(-1) }).waitFor();
    assert.ok(await page.evaluate(() => globalThis.document.activeElement.closest('#spec-change')));
    await fits();
    await page.getByRole('button', { name: '設計書に戻る' }).press('Enter');
    await panel.getByRole('button', { name: '見直して確認済みにする' }).waitFor();

    // 設計書を直して保存しても、人が確認するまで要再確認のままにする。
    await page.locator('#content').fill('氏名欄を必須にする ' + width);
    await panel.getByRole('button', { name: '見直して確認済みにする' }).press('Enter');
    await panel.getByText(/先に「変更を保存」/).waitFor();
    await page.locator('#save').press('Enter');
    await page.locator('#status', { hasText: '要再確認のままです' }).waitFor();
    await panel.getByRole('button', { name: '見直して確認済みにする' }).press('Enter');
    await panel.getByText('現在の仕様書で確認済みとして記録しました。').waitFor();
    assert.equal(
      await page.evaluate(() => globalThis.document.activeElement.getAttribute('role')),
      'status',
    );
    assert.equal(await row.getByText('要再確認').count(), 0);
    await fits();
  }
  await page.reload();
  await panel.getByText('確認済み', { exact: true }).waitFor();
});

test('版の記録がない古い設計書は、区別して示し、1回の操作で記録する', async (t) => {
  const { page, save, go } = await open(t);
  const { id } = await save(spec);
  // 版を渡さない登録は、この機能より前に作った設計書と同じ保存内容になる。
  await save({ ...spec, type: 'DESIGN', title: '旧画面', sourceIds: [id] });
  await go('/tasks?view=list');
  await page.locator('#check-phase').click();
  await page.locator('#phase-results summary', { hasText: /設計\s未確認 1件/ }).click();
  await page.getByRole('link', { name: '確認した版を記録' }).click();
  const panel = page.locator('#design-check');
  await panel.getByText('版の記録なし', { exact: true }).first().waitFor();
  await panel.getByRole('button', { name: '現在の版で確認済みにする' }).click();
  await panel.getByText('現在の仕様書で確認済みとして記録しました。').waitFor();
  await go('/tasks?view=list');
  await page.locator('#check-phase').click();
  await page.locator('#phase-results summary', { hasText: /設計\s確認済み 1件/ }).waitFor();
});

test('設計レビューの不適合を工程確認から開き、直した設計書を再確認して解消する', async (t) => {
  const { page, save, post, projectId, go, fits } = await open(t);
  const { id } = await save(spec);
  const design = await save({ ...spec, type: 'DESIGN', title: '受付画面', sourceIds: [id] });
  const inspect = (body) => post('inspection', { projectId, ...body });
  const table = await inspect({
    action: 'create',
    title: '設計の確認',
    purpose: 'review',
    items: [{ text: '必須項目' }],
  });
  const gate = async (counts) => {
    await go('/tasks?view=list');
    await page.locator('#check-phase').click();
    await page.locator('#phase-results summary', { hasText: counts }).click();
  };
  const record = async (status) => {
    const form = page.locator('#history form').first();
    await form.locator('select').selectOption(status);
    await form.locator('input').fill('受付画面 1行目');
    await form.locator('textarea').fill('必須の印');
    await form.getByRole('button', { name: '結果を保存' }).click();
    await form.getByText('保存しました。').waitFor();
  };
  await go('/inspection?view=check&purpose=review');
  await page.locator('#table').selectOption(table.id);
  await page.locator('#target').selectOption(design.id);
  await page.locator('#start').click();
  await record('fail');
  await gate(/設計\s失敗 1件/);
  await save({ action: 'update', id: design.id, content: '直した設計' });
  await gate(/設計\s古い結果 1件/);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('link', { name: '確認履歴で再確認' }).click();
  // 履歴だけの表示から選び直すと、開始ボタンのある画面へ進める。
  await page.getByRole('button', { name: '再確認用に表と対象を選択' }).press('Enter');
  await page.locator('#start').waitFor();
  assert.equal(await page.locator('#target').inputValue(), design.id);
  await fits();
  await page.locator('#start').press('Enter');
  await record('pass');
  await gate(/設計\s未確認 1件、確認済み 1件/);
});
