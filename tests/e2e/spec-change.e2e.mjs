import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage } from '../helpers/review-browser.mjs';

test('設計画面で保存版を比較し、確認後だけ修正タスクを追加', async (t) => {
  const { repo, launch } = reviewWorkspace(t);
  const { url, request } = await launch();
  const post = async (path, data) => {
    const r = await request('/api/' + path, data);
    assert.equal(r.status, 200);
    return r.json();
  };
  const { activeProjectId: projectId } = await post('projects', {
    action: 'create',
    directory: repo,
    name: '合成案件',
  });
  const { id } = await post('design', {
    projectId,
    action: 'create',
    type: 'SPEC',
    title: '受付',
    content: '入力任意',
  });
  await post('design', {
    projectId,
    action: 'create',
    type: 'DESIGN',
    title: '確認欄',
    content: '欄',
    sourceIds: [id],
  });
  await post('design', { projectId, action: 'update', id, content: '入力必須' });
  const page = await reviewPage(t);
  page.setDefaultTimeout(7000);
  await page.goto(url.origin + '/design' + url.hash);
  const panel = page.locator('#spec-change');
  await panel.locator('summary').click();
  const click = (name) => panel.getByRole('button', { name, exact: true }).click();
  // 解放するまで要求を止める。times で経路を使い切ると、他の保留中の要求まで進むため使わない。
  const hold = async (path) => {
    const arrived = Promise.withResolvers();
    const released = Promise.withResolvers();
    await page.route(path, async (route) => {
      arrived.resolve();
      await released.promise;
      await route.continue();
    });
    return { arrived: arrived.promise, release: released.resolve };
  };
  const cdp = await page.context().newCDPSession(page);
  const announced = async () => {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const status = nodes.filter((node) => !node.ignored && node.role?.value === 'status');
    const ids = new Set(status.flatMap((node) => node.childIds));
    return nodes
      .filter((node) => ids.has(node.nodeId))
      .map((node) => node.name?.value)
      .join('');
  };
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await click('影響を分析');
    await panel.getByText(/旧 1行.*入力任意/).waitFor();
    await panel.getByText(/新 1行.*入力必須/).waitFor();
    await panel.getByRole('checkbox').check();
    await click('選択を確認');
    await panel.getByText('作成する').waitFor();
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
    if (width === 1280) {
      await click('戻る');
      // 分析し直す間は、選択済みの旧結果を残さず、応答後に選び直す。
      const analysis = await hold('**/api/spec-change');
      await click('影響を分析');
      await analysis.arrived;
      // 表示だけでなく、ブラウザーのアクセシビリティツリーにも出ることを確かめる。
      assert.match(await announced(), /分析しています。/);
      assert.equal(await panel.locator('input, .revision-lines').count(), 0);
      // 復帰時の案件確認中に応答が届いたら、結果を出さず、理由と次の操作を示す。
      const checking = await hold('**/api/projects');
      await page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
      await checking.arrived;
      analysis.release();
      // 確認中は作業欄ごと隠れる。確認が終わったら案内が見える。
      const retry = panel.locator('[role=status]', { hasText: 'もう一度「影響を分析」' });
      await retry.waitFor({ state: 'attached' });
      assert.equal(await page.locator('#app-nav[data-project-state=ready]').count(), 0);
      checking.release();
      await page.locator('#app-nav[data-project-state=ready]').waitFor({ state: 'attached' });
      await retry.waitFor();
      assert.match(await announced(), /結果を表示していません/);
      assert.equal(await panel.locator('input, .revision-lines').count(), 0);
      await click('影響を分析');
      await panel.getByRole('checkbox').waitFor();
      assert.equal(await panel.getByRole('checkbox').isChecked(), false);
      assert.ok(await panel.getByRole('button', { name: '選択を確認' }).isDisabled());
      await panel.getByRole('checkbox').check();
    }
  }
  await click('作成する');
  await panel.getByText('1件を作成しました。').waitFor();
  await click('影響を分析');
  await panel.getByText(/作成済み/).waitFor();
  assert.ok(await panel.getByRole('checkbox').isDisabled());
});
