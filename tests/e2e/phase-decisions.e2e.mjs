import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as trace from '../../app/core/trace.mjs';
import { saveDocument } from '../../app/server/design.mjs';
import { reviewPage, reviewWorkspace } from '../helpers/review-browser.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

const shots = process.env.SCREENSHOT_DIR;

async function prepare(t) {
  const { repo, registry, launch } = reviewWorkspace(t);
  updateProjects(registry, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects.push({
      id: 'PROJECT-a',
      name: '合成案件',
      directory: repo,
      records: [],
      links: [],
    });
  });
  const save = (body) =>
    updateProjects(registry, (db) => saveDocument(db.projects[0], body, trace, db));
  const spec = save({
    action: 'create',
    type: 'SPEC',
    title: '備品貸出の仕様',
    content: '# 貸出\n\n- 備品を貸し出せる\n',
  });
  const { url, request } = await launch();
  const page = await reviewPage(t, { viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/409/.test(message.text())) errors.push(message.text());
  });
  const open = async () => {
    await page.goto('about:blank');
    await page.goto(url.origin + '/tasks?view=list' + url.hash);
    await page.locator('#workspace').waitFor();
  };
  // ボタンと結果が、スクロールしなくても見える位置にあるか。
  const visible = (locator) =>
    locator.evaluate((node) => {
      const { top, bottom } = node.getBoundingClientRect();
      return top >= 0 && bottom <= globalThis.innerHeight;
    });
  const fits = () =>
    page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth);
  const shot = async (name) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, name + '.png'), fullPage: true });
  };
  const rows = () => readProjects(registry).projects[0].phaseDecisions ?? [];
  const edit = (change) => updateProjects(registry, (db) => void change(db.projects[0]));
  return { page, url, request, edit, open, save, spec, visible, fits, shot, rows, errors };
}

test('キーボードだけで工程を判定し、後の変更と以前の判定を見て、やり直せる', async (t) => {
  const { page, request, edit, open, save, spec, visible, fits, shot, rows, errors } =
    await prepare(t);
  await request('/api/display-name', { displayName: '田中' });
  await open();
  await page.locator('#check-phase').press('Enter');
  const design = page.locator('#phase-design');
  await design.getByText('未判定').waitFor();
  await page.locator('#phase-decide-design').press('Enter');
  const form = page.locator('#phase-form-design');
  await form.getByText('要件定義（未判定）').waitFor();
  assert.ok(await form.getByText('「田中」の名前で記録します').isVisible());
  await shot('form-1280');
  // 開いた直後は「完了」にいる。矢印キーで選び、Tab で理由へ進む。
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await page.keyboard.type('設計書は次の版で書く');
  await page.locator('#phase-save-design').press('Enter');
  const status = design.locator('.phase-status');
  await status.getByText('判定を記録しました。').waitFor();
  assert.ok(await visible(status));
  await page.waitForFunction(() => globalThis.document.activeElement.id === 'phase-decide-design');
  assert.deepEqual(
    rows().map(({ phase, result, reason, name }) => [phase, result, reason, name]),
    [['design', 'conditional', '設計書は次の版で書く', '田中']],
  );
  assert.equal(await design.getByText('判定後に変更あり').count(), 0);

  save({ action: 'update', id: spec.id, content: '# 貸出\n\n- 備品を返せる\n' });
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await open();
    await page.locator('#check-phase').press('Enter');
    await design.getByText('判定後に変更あり 1件').waitFor();
    await design.getByText('仕様書「備品貸出の仕様」：内容が変わりました').waitFor();
    assert.ok(await fits());
    await shot('changed-' + width);
  }
  // 幅360のまま、差し戻しとして判定し直す。以前の判定は残る。
  await page.locator('#phase-decide-design').press('Enter');
  await form.getByText('差し戻し').click();
  await form.locator('textarea').fill('返却の設計を足す');
  await shot('form-360');
  await page.locator('#phase-save-design').press('Enter');
  await status.getByText('判定を記録しました。').waitFor();
  assert.ok(await visible(status));
  assert.equal(await design.getByText('判定後に変更あり').count(), 0);
  const past = design.locator('details', { hasText: 'これまでの判定 2件' });
  await past.locator(':scope > summary').press('Enter');
  await past.getByRole('button', { name: 'その時の根拠を見る' }).last().press('Enter');
  await past.getByText('仕様に対応する設計なし　備品貸出の仕様').waitFor();
  assert.ok(await fits());
  await shot('history-360');
  await page.setViewportSize({ width: 1280, height: 800 });
  await shot('history-1280');
  assert.equal(rows().length, 2);
  // 最新でない判定の版の一覧が壊れても、古い版を消していないことを、オフのときも知らせる。
  edit((project) => (project.phaseDecisions[0].materials = {}));
  for (const disabled of [[], ['check_phase_gate']])
    for (const width of [1280, 360]) {
      edit((project) => (project.toolSettings = { disabled }));
      await page.setViewportSize({ width, height: 800 });
      await open();
      await page.locator('#check-phase').press('Enter');
      const notice = page.locator('#phase-results').getByText(/判定の記録のうち1件は/);
      await notice.waitFor();
      assert.ok(await visible(notice));
      const off = page.getByText('オンにすると判定できます。');
      assert.equal(await off.count(), disabled.length);
      assert.ok(await fits());
      await shot((disabled.length ? 'off-' : 'unsound-') + width);
    }
  edit((project) => (project.toolSettings = { disabled: [] }));
  await open();
  // タスクの操作は、未完了や差し戻しの工程があっても続けられる。
  await page.locator('#add').click();
  await page.locator('#title').fill('手で作る作業');
  await page.locator('#save').click();
  await page.locator('#list').getByText('手で作る作業').waitFor();
  assert.deepEqual(errors, []);
});

test('表示後に根拠が変わると記録せず、理由を残したまま確認し直せる', async (t) => {
  const { page, open, save, spec, visible, fits, shot, rows, errors } = await prepare(t);
  const asked = [];
  page.on('dialog', async (dialog) => {
    asked.push(dialog.message());
    await dialog.dismiss();
  });
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await open();
    await page.locator('#check-phase').click();
    await page.locator('#phase-decide-requirements').click();
    const form = page.locator('#phase-form-requirements');
    await form.getByText('名前なしで記録します。').waitFor();
    await form.locator('textarea').fill('非機能は後で決める');
    save({ action: 'update', id: spec.id, content: '# 貸出\n\n- 幅 ' + width + '\n' });
    await page.locator('#phase-save-requirements').press('Enter');
    const problem = form.getByText(/記録していません。表示した後に/);
    await problem.waitFor();
    assert.ok(await visible(problem));
    assert.equal(rows().length, width === 1280 ? 0 : 1);
    await shot('moved-' + width);
    // 書きかけがある間は、移る前に確かめる。断ればそのまま残る。
    await page
      .locator('#design, #app-nav a[href^="/design"]')
      .last()
      .evaluate((a) => a.click());
    assert.equal(asked.length, width === 1280 ? 1 : 2);
    assert.equal(await form.locator('textarea').inputValue(), '非機能は後で決める');
    await page.getByRole('button', { name: '根拠を確認し直す' }).press('Enter');
    await page.getByText('根拠を確認し直しました。').waitFor();
    assert.equal(await form.locator('textarea').inputValue(), '非機能は後で決める');
    await page.locator('#phase-save-requirements').press('Enter');
    await page.locator('#phase-requirements').getByText('判定を記録しました。').waitFor();
    assert.ok(await fits());
  }
  assert.deepEqual(
    rows().map((row) => row.name),
    [null, null],
  );
  assert.deepEqual(errors, []);
});
