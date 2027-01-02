import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as trace from '../../app/core/trace.mjs';
import { saveDocument } from '../../app/server/design.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { reviewPage, reviewWorkspace } from '../helpers/review-browser.mjs';

const shots = process.env.SCREENSHOT_DIR;
const content = [
  '# 貸出',
  '',
  '- 備品を貸し出せる',
  '- 返却期限は14日とする',
  '- REQ-01 延滞した利用者には貸し出さない',
  '- 以下は参考資料を参照',
  '',
].join('\n');

async function prepare(t) {
  const { repo, aux, registry, launch } = reviewWorkspace(t);
  updateProjects(registry, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.displayName = '田中';
    db.projects.push(
      { id: 'PROJECT-a', name: '合成案件', directory: repo, records: [], links: [] },
      { id: 'PROJECT-b', name: '別の案件', directory: aux, records: [], links: [] },
    );
  });
  const save = (body) =>
    updateProjects(registry, (db) => saveDocument(db.projects[0], body, trace, db));
  const spec = save({ action: 'create', type: 'SPEC', title: '備品貸出の仕様', content });
  const other = save({
    action: 'create',
    type: 'SPEC',
    title: '通知の仕様',
    content: '- 知らせる',
  });
  const { url } = await launch();
  const page = await reviewPage(t, { viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/409/.test(message.text())) errors.push(message.text());
  });
  const open = async (query = '') => {
    await page.goto(url.origin + '/traceability?view=requirements' + query + url.hash);
    await page.locator('#requirements [data-group=candidates]').waitFor();
  };
  // 結果が、スクロールしなくても見える位置にあるか。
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
  const group = (key) => page.locator('#requirements [data-group=' + key + ']');
  const told = async (key, text) => {
    const notice = group(key).locator('[data-notice]').filter({ hasText: text });
    await notice.waitFor();
    assert.ok(await visible(notice), text);
    assert.ok(await notice.evaluate((node) => node === node.ownerDocument.activeElement));
  };
  const rows = () => readProjects(registry).projects[0].requirements ?? [];
  return { page, url, open, save, spec, other, group, told, fits, shot, rows, errors };
}

test('キーボードだけで要件を確定し、仕様書の変更後に引き継ぎ・確定し直し・取り下げができる', async (t) => {
  const { page, open, save, spec, group, told, fits, shot, rows, errors } = await prepare(t);
  await open();
  const boxes = group('candidates').locator('input[type=checkbox]');
  assert.equal(await boxes.count(), 4);
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await fits());
    await shot('candidates-' + width);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await boxes.last().press('Space');
  const save1 = group('candidates').getByRole('button', { name: /を確定/ });
  assert.equal(await save1.textContent(), '選んだ3件を確定（外した1件は対象外）');
  await save1.press('Enter');
  await told('candidates', '3件を確定しました。1件を対象外にしました。');
  assert.deepEqual(
    rows().map(({ number, status, history }) => [number, status, history[0].name]),
    [
      ['R-1', 'confirmed', '田中'],
      ['R-2', 'confirmed', '田中'],
      ['REQ-01', 'confirmed', '田中'],
      [null, 'excluded', '田中'],
    ],
  );

  // 行が動いただけでは確認を求めず、対象外も再び出ない。
  save({ action: 'update', id: spec.id, content: '# 先頭\n\n' + content });
  await open();
  assert.equal(await group('review').count(), 0);
  assert.equal(await boxes.count(), 0);

  const changed = content
    .replace('14日', '7日')
    .replace('貸し出さない', '貸し出さず、理由を示す')
    .replace('- 備品を貸し出せる\n', '');
  save({ action: 'update', id: spec.id, content: changed });
  await open();
  assert.equal(await group('review').locator('[data-id]').count(), 3);
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await fits());
    await shot('review-' + width);
  }
  // 幅360のまま、番号が同じ行、引き継ぎ、取り下げの順に処理する。
  const item = (number) => group('review').locator('li', { hasText: number }).first();
  await item('REQ-01').getByRole('button', { name: '確定し直す' }).press('Enter');
  await told('review', 'REQ-01を、選んだ文で確定しました');
  const target = page.getByLabel('R-2の引き継ぎ先');
  assert.equal(await target.inputValue(), '', '自動では選ばない');
  await target.focus();
  await target.selectOption({ label: '返却期限は7日とする（3行）' });
  await item('R-2').getByRole('button', { name: '引き継ぐ' }).press('Enter');
  await told('review', 'R-2を、選んだ文で確定しました');
  await item('R-1').getByRole('button', { name: '取り下げ' }).press('Enter');
  await told('review', 'R-1を取り下げました');
  assert.ok(await fits());
  await shot('settled-360');
  assert.deepEqual(
    rows().map(({ number, status, text }) => [number, status, text]),
    [
      ['R-1', 'withdrawn', '備品を貸し出せる'],
      ['R-2', 'confirmed', '返却期限は7日とする'],
      ['REQ-01', 'confirmed', 'REQ-01 延滞した利用者には貸し出さず、理由を示す'],
      [null, 'excluded', '以下は参考資料を参照'],
    ],
  );
  await group('withdrawn').locator(':scope > summary').press('Enter');
  await page.setViewportSize({ width: 1280, height: 800 });
  await shot('settled-1280');
  await page.getByRole('button', { name: 'R-1を文を消す' }).press('Enter');
  await group('withdrawn').getByText('消した文は元に戻せません').waitFor();
  await shot('erase-1280');
  await group('withdrawn').getByRole('button', { name: 'やめる' }).press('Enter');
  await page.getByRole('button', { name: 'R-1を確定に戻す' }).press('Enter');
  await told('withdrawn', 'R-1を確定に戻しました');
  assert.deepEqual(errors, []);
});

test('別の画面で仕様書が変わると保存せず、選択を残したまま読み込み直せる', async (t) => {
  const { page, url, open, save, spec, other, group, told, fits, shot, rows, errors } =
    await prepare(t);
  await page.setViewportSize({ width: 360, height: 800 });
  await open();
  const box = group('candidates').locator('li', { hasText: '以下は参考' }).locator('input');
  await box.uncheck();
  save({ action: 'update', id: spec.id, content: content + '- 予約できる\n' });
  await group('candidates')
    .getByRole('button', { name: /を確定/ })
    .click();
  const problem = group('candidates').getByText(/保存していません。表示した後に/);
  await problem.waitFor();
  assert.ok(
    await problem.evaluate((node) => {
      const { top, bottom } = node.getBoundingClientRect();
      return top >= 0 && bottom <= globalThis.innerHeight;
    }),
  );
  assert.ok(await fits());
  await shot('conflict-360');
  assert.equal(rows().length, 0);
  await group('candidates').getByRole('button', { name: '一覧を読み込み直す' }).click();
  await group('candidates').getByText('予約できる').waitFor();
  assert.equal(await box.isChecked(), false);

  // 対応表のタブ、別の仕様書、ほかのウィンドウから戻った後も残る。
  await page.locator('.screen-links [data-screen=matrix]').click();
  await page.locator('#rows tr').first().waitFor();
  assert.ok(await page.locator('#requirements').isHidden());
  await page.locator('.screen-links [data-screen=requirements]').click();
  assert.equal(await box.isChecked(), false);
  const picker = page.locator('#requirement-spec');
  await picker.selectOption(other.id);
  await group('candidates').getByText('知らせる').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('specId'), other.id);
  await picker.selectOption(spec.id);
  await group('candidates').getByText('予約できる').waitFor();
  assert.equal(await box.isChecked(), false);
  await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
  await page.locator('#app-nav[data-project-state=ready]').waitFor();
  assert.equal(await box.isChecked(), false);

  // 画面を離れる前と再読み込みの前に1度だけ確かめる。
  const asked = [];
  let accept = false;
  page.on('dialog', async (dialog) => {
    asked.push(dialog.type());
    await (accept ? dialog.accept() : dialog.dismiss());
  });
  const away = page.locator('#app-footer a[href*="/tasks"]');
  await away.click();
  assert.deepEqual(asked, ['confirm']);
  assert.equal(await box.isChecked(), false);
  // 取り消すとページは読み込まれないため、応答を待たずに確かめる。
  await page.evaluate(() => void globalThis.setTimeout(() => globalThis.location.reload()));
  while (asked.length < 2) await page.waitForTimeout(20);
  assert.deepEqual(asked, ['confirm', 'beforeunload']);
  assert.equal(await box.isChecked(), false);
  await group('candidates')
    .getByRole('button', { name: /を確定/ })
    .click();
  await told('candidates', '4件を確定しました。1件を対象外にしました。');
  assert.equal(rows().length, 5);
  // 保存した後は、確かめずに移動できる。選択があれば、確かめた後に1度で移動する。
  await open('&specId=' + other.id);
  await group('candidates').locator('input').uncheck();
  accept = true;
  asked.length = 0;
  await away.click();
  await page.waitForURL(/\/tasks/);
  assert.deepEqual(asked, ['confirm']);
  await page.goto(url.origin + '/traceability' + url.hash);
  await page.locator('#rows tr').first().waitFor();
  assert.ok(await page.locator('#requirements').isHidden(), '引数のない画面には出さない');
  assert.deepEqual(errors, []);
});

test('案件を切り替えると前の案件の選択と仕様書を引き継がず、削除した仕様書の要件は残る', async (t) => {
  const { page, url, open, spec, group, told, errors } = await prepare(t);
  await open('&specId=' + spec.id);
  await group('candidates')
    .getByRole('button', { name: /を確定/ })
    .click();
  await told('candidates', '4件を確定しました。');
  await page.locator('#app-project').selectOption('PROJECT-b');
  await page.getByText('仕様書がまだありません。').waitFor();
  assert.equal(new URL(page.url()).searchParams.has('specId'), false);
  await page.getByRole('link', { name: '仕様書を登録する' }).waitFor();
  await page.locator('#app-project').selectOption('PROJECT-a');
  await group('confirmed').getByText('備品を貸し出せる').waitFor();
  await page.goto(url.origin + '/traceability?view=requirements&specId=SPEC-none' + url.hash);
  await page.getByText(/仕様書が見つかりません/).waitFor();
  await group('confirmed').getByText('備品を貸し出せる').waitFor();
  assert.deepEqual(errors, []);
});
