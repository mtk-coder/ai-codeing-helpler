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
  // 長い一覧では、part の範囲だけを撮る。
  const shot = async (name, part) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    const path = join(shots, name + '.png');
    if (!part) return page.screenshot({ path, fullPage: true });
    await part.scrollIntoViewIfNeeded();
    await page.screenshot({ path });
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
  const item = (number) =>
    group('review')
      .locator('li')
      .filter({ has: page.locator('strong', { hasText: number }) });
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

test('先に確定した行への結び直し、まとめた引き継ぎ、確定の取り消し、除いた行を画面で確かめる', async (t) => {
  const { page, open, save, spec, group, told, fits, shot, rows, errors } = await prepare(t);
  const write = (lines) => save({ action: 'update', id: spec.id, content: lines.join('\n') });
  const both = async (name, part) => {
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await fits());
      await shot(name + '-' + width, part);
    }
  };
  const confirm = group('candidates').getByRole('button', { name: /を確定/ });
  const names = ['検索', '登録', '通知', '予約'];
  const list = (all) => all.map((name, i) => '(' + (i + 1) + ') ' + name + 'できる');
  const codes = (all) => all.map((name, i) => 'REQ-' + (i + 1) + ' ' + name + 'を記録する');
  const tail = ['', '| No | 内容 |', '|---|---|'];
  const table = (all) => [...tail, ...all.map((name, i) => '| ' + (i + 1) + ' | ' + name + ' |')];

  // 候補に含めていない行と閉じ忘れを示し、番号付きの見出しは候補に出す。
  write(['# 貸出', '## FR-001 返却できる', ...list(names), '```', '囲みの後の行']);
  await open();
  await group('candidates').getByText('FR-001 返却できる').waitFor();
  await page.getByText('7行で始まるコードの囲みが閉じていません').waitFor();
  const skipped = group('candidates').locator('details', { hasText: '候補に含めていない行' });
  await skipped.locator('summary').press('Enter');
  await skipped.getByText('8行　囲みの後の行').waitFor();
  await both('skipped', skipped);

  // まとめた確定を、確かめてから1回で取り消す。
  await confirm.press('Enter');
  await told('candidates', '5件を確定しました。');
  const undo = group('candidates').getByRole('button', { name: '直前の確定5件を取り消す' });
  await undo.press('Enter');
  const question = group('candidates').getByRole('group', { name: /取り消しますか/ });
  await both('undo', question);
  await question.getByRole('button', { name: '取り消して候補に戻す' }).press('Enter');
  await told('candidates', '直前の確定5件を取り消し、候補に戻しました。');
  assert.equal(rows().length, 0);

  // 1行を足して番号がずれた要件は、外したものを除いてまとめて引き継ぐ。
  write([...list(names), ...codes(names.slice(0, 2)), ...table(['甲', '乙'])]);
  await open();
  await confirm.press('Enter');
  await told('candidates', '8件を確定しました。');
  write([
    ...list(['延長', ...names]),
    ...codes(['延長', ...names.slice(0, 2)]),
    ...table(['丙', '甲', '乙']),
  ]);
  await open();
  await page.getByText('行の番号がずれた要件が2件あります').waitFor();
  await both('shifted');
  const moves = group('review').locator('details', { hasText: 'まとめて確かめる' });
  await moves.locator(':scope > summary').press('Enter');
  const second = moves.locator('li', { has: page.getByText('REQ-2', { exact: true }) });
  await second.locator('input').press('Space');
  // 番号は折り返さず、前の文と今の文は上下に並ぶ。
  const [before, now] = await second
    .locator('small')
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top));
  assert.ok(now > before);
  await both('moves', moves);
  await moves.getByRole('button', { name: '選んだ5件を、まとめて引き継ぐ' }).press('Enter');
  await told('review', '5件を、一覧の今の文で確定し直しました');
  assert.equal(rows().find(({ number }) => number === 'R-1').text, '(2) 検索できる');

  // 残した要件の行を先に別の要件として確定しても、取り下げれば正しい行へ引き継げる。
  await confirm.press('Enter');
  await told('candidates', '4件を確定しました。');
  const other = rows().find(({ text }) => text === 'REQ-3 登録を記録する').number;
  await both('rival', group('review').locator('li').first());
  await group('review')
    .getByText(other + 'として確定済みです')
    .waitFor();
  await group('confirmed')
    .getByRole('button', { name: other + 'を取り下げ', exact: true })
    .press('Enter');
  await told('confirmed', other + 'を取り下げました');
  const target = page.getByLabel('REQ-2の引き継ぎ先');
  assert.equal(await target.inputValue(), '', '初めから選ばない');
  await target.selectOption({ label: 'REQ-3 登録を記録する（8行）' });
  await page.getByRole('button', { name: 'REQ-2を引き継ぐ' }).press('Enter');
  await told('review', 'REQ-2を、選んだ文で確定しました');
  assert.equal(rows().find(({ number }) => number === 'REQ-2').text, 'REQ-3 登録を記録する');

  // 確定済みの要件も、ほかに選べる行があれば結び直せる。
  write([...codes(['延長', ...names.slice(0, 2)]), '- 新しい行']);
  await open();
  const again = group('confirmed').getByRole('button', { name: 'REQ-2を別の行に結び直す' });
  await again.press('Enter');
  await both('relink', page.getByLabel('REQ-2の引き継ぎ先'));
  assert.deepEqual(errors, []);
});

test('番号の入れ替え、表の番号の変更、100件を超える確定、文を消した後の戻し方を画面で確かめる', async (t) => {
  const { page, open, save, spec, group, told, fits, shot, rows, errors } = await prepare(t);
  const text = (pair, number, more = []) =>
    [
      '99.9%以上の稼働率とする',
      'REQ-01 ' + pair[0],
      'REQ-02 ' + pair[1],
      '',
      '| 番号 | 要件 |',
      '|---|---|',
      '| ' + number + ' | 通知できる |',
      '',
      '| 用語 | 説明 |',
      '|---|---|',
      '| 備品 | 貸し出す物 |',
      '',
      ...more,
    ].join('\n');
  const many = Array.from({ length: 140 }, (_, i) => '- 条件その' + i);
  save({
    action: 'update',
    id: spec.id,
    content: text(['検索できる', '登録できる'], 101, many),
  });
  await open();
  const header = group('candidates').locator('li', { hasText: '用語 / 説明' });
  assert.equal(await header.locator('input').isChecked(), false);
  await header.getByText('表の見出しのようです').waitFor();
  const all = page.getByLabel(/表示していない46件も、まとめて処理する/);
  await all.press('Space');
  const confirm = group('candidates').getByRole('button', { name: /を確定/ });
  assert.equal(
    await confirm.textContent(),
    '選んだ145件を確定（外した1件は対象外）。うち46件は表示していません',
  );
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await fits());
    await shot('many-' + width, confirm);
  }
  await confirm.press('Enter');
  await told('candidates', '145件を確定しました。1件を対象外にしました。');
  assert.equal(rows().length, 146);
  assert.equal(rows()[0].text, '99.9%以上の稼働率とする');

  save({
    action: 'update',
    id: spec.id,
    content: text(['登録できる', '検索できる'], 201, many).replace('99.9%', '90.9%'),
  });
  await open();
  assert.equal(await group('review').locator('[data-id]').count(), 4);
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await fits());
    if (shots)
      await group('review').screenshot({ path: join(shots, 'renumber-' + width + '.png') });
  }
  for (const [number, body] of [
    ['REQ-01', 'REQ-02 検索できる（3行）'],
    ['REQ-02', 'REQ-01 登録できる（2行）'],
  ]) {
    const target = page.getByLabel(number + 'の引き継ぎ先');
    assert.equal(await target.inputValue(), '');
    await target.selectOption({ label: body });
    await page
      .getByRole('button', { name: new RegExp('^' + number + 'を(選んだ文で確定し直す|引き継ぐ)') })
      .press('Enter');
    await told('review', number + 'を、選んだ文で確定しました');
  }
  await page.getByRole('button', { name: /今の番号で確定し直す/ }).press('Enter');
  await told('review', '今の行の番号で確定し直しました');
  const find = (word) => rows().find((row) => row.text?.includes(word));
  assert.deepEqual(
    [find('検索').number, find('登録').number, find('通知').marks[0].value],
    ['REQ-01', 'REQ-02', '201'],
  );

  const { id, number } = find('検索');
  const item = (key) => group(key).locator('[data-id="' + id + '"]');
  const folded = item('confirmed').locator('summary');
  await folded.press('Enter');
  await item('confirmed').getByText('前の文：REQ-01 検索できる').waitFor();
  await item('confirmed').getByRole('button', { name: '取り下げ' }).press('Enter');
  await told('confirmed', number + 'を取り下げました');
  await group('withdrawn').locator(':scope > summary').press('Enter');
  await item('withdrawn').getByRole('button', { name: '文を消す' }).press('Enter');
  await item('withdrawn').getByText('もう一度要件にするときは').waitFor();
  await shot('erase-360', item('withdrawn'));
  await item('withdrawn')
    .getByRole('button', { name: '文を消す', exact: true })
    .last()
    .press('Enter');
  await told('withdrawn', number + 'の文を消しました');
  assert.ok(!JSON.stringify(rows()).includes('検索できる'));
  assert.ok(await fits());
  await shot('erased-360', item('withdrawn'));
  await item('withdrawn').getByRole('button', { name: '仕様書の文で確定に戻す' }).press('Enter');
  await told('withdrawn', number + 'を、仕様書の今の文で確定に戻しました');
  assert.equal(rows().find((row) => row.id === id).text, 'REQ-02 検索できる');
  assert.deepEqual(errors, []);
});
