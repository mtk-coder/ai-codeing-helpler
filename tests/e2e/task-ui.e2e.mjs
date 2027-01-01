import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { reviewWorkspace, reviewPage, taskRecords } from '../helpers/review-browser.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const long = 'とても長い名前のタスク'.repeat(8) + 'x'.repeat(60);
const make = (prefix, rows, planId = 'PLAN-1') =>
  rows.map(([title, status, extra], i) => ({
    id: 'TASK-' + prefix + i,
    title,
    status,
    planId,
    stepId: null,
    dependsOn: [],
    specIds: [],
    checkpoint: null,
    ...extra,
  }));
const rows = [
  ['完了した準備', 'done'],
  ['未着手の作業', 'pending', { dependsOn: ['TASK-a0', 'TASK-a2'] }],
  ['作業中の作業', 'in_progress'],
  ['承認待ちの作業', 'awaiting_approval'],
  ['中断した作業', 'in_progress', { checkpoint: { checked: [], remaining: ['確認'] } }],
  [long, 'pending'],
];

async function workspace(t, tasks = make('a', rows), viewport = { width: 1366, height: 900 }) {
  const { repo, aux, registry, launch } = reviewWorkspace(t);
  const plans = [{ id: 'PLAN-1', title: '計画', specIds: [], steps: [] }];
  updateProjects(registry, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects.push(
      { id: 'PROJECT-a', name: '案件A', directory: repo, ...taskRecords(tasks, plans) },
      {
        id: 'PROJECT-b',
        name: '案件B',
        directory: aux,
        ...taskRecords(make('b', [['別案件の作業', 'pending'], ['別案件の完了', 'done']])),
      },
    );
  });
  const { url } = await launch();
  const page = await reviewPage(t, { viewport });
  page.setDefaultTimeout(10000);
  const stored = () => readProjects(registry).projects[0].tasks;
  const finish = (id) =>
    updateProjects(registry, (db) => {
      const project = db.projects[0];
      for (const row of [...project.tasks, ...project.records])
        if (row.id === id) row.status = 'done';
    });
  return { page, stored, finish, open: (path) => page.goto(url.origin + path + url.hash) };
}
const tab = (page, name) => page.getByRole('tab', { name });
const active = /^未着手・作業中・承認待ち/;
const fits = (page) =>
  page.locator('html').evaluate((el) => el.scrollWidth <= el.ownerDocument.defaultView.innerWidth);
async function readable(page, ...include) {
  await page.evaluate(axe);
  const found = await page.evaluate(
    async (include) =>
      (
        await globalThis.axe.run(
          { include },
          {
            runOnly: [
              'color-contrast',
              'aria-required-children',
              'aria-required-parent',
              'aria-valid-attr-value',
              'nested-interactive',
              'label',
              'select-name',
            ],
          },
        )
      ).violations.length,
    include,
  );
  assert.equal(found, 0);
}

test('タスク一覧は完了を別タブに分け、保存後の移動先と編集中の場所を示す', async (t) => {
  const { page, stored, open } = await workspace(t);
  await open('/tasks');
  await tab(page, active).waitFor();
  const visible = page.locator('#list button:visible');
  assert.equal(await tab(page, active).innerText(), '未着手・作業中・承認待ち 5件');
  assert.equal(await tab(page, active).getAttribute('aria-selected'), 'true');
  // 中断中は作業中側に含める。
  assert.equal(await visible.count(), 5);
  assert.match(await page.locator('#list').innerText(), /中断中/);
  assert.doesNotMatch(await page.locator('#list').innerText(), /完了した準備/);
  await tab(page, active).press('ArrowRight');
  assert.equal(await tab(page, /^完了 1件/).getAttribute('aria-selected'), 'true');
  assert.ok(await tab(page, /^完了 1件/).evaluate((el) => el === el.ownerDocument.activeElement));
  assert.deepEqual(await visible.allTextContents(), ['完了した準備']);
  // 見出しではタブの名前と件数を繰り返さず、読み上げにだけタブの名前を補う。
  const heading = page.locator('#list-fold > summary');
  assert.equal((await heading.locator('h3').evaluate((el) => el.lastChild.textContent)).trim(), '一覧');
  await page.getByRole('heading', { name: /^完了の\s?一覧$/ }).waitFor();
  assert.doesNotMatch(await heading.innerText(), /1件/);
  await page.getByRole('button', { name: '「未着手・作業中・承認待ち」タブを表示' }).click();
  assert.equal(
    await page.evaluate(() => globalThis.document.activeElement.getAttribute('aria-current')),
    'true',
  );

  await page.locator('#list button', { hasText: '作業中の作業' }).click();
  await page.locator('#status').selectOption('done');
  await page.locator('#save').click();
  await page.locator('#message').filter({ hasText: '「完了」タブに移りました' }).waitFor();
  assert.equal(stored()[2].status, 'done');
  assert.equal(await tab(page, active).innerText(), '未着手・作業中・承認待ち 4件');
  assert.equal(await tab(page, active).getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#title').inputValue(), '作業中の作業');
  await page.locator('#elsewhere').getByText(/「完了」タブにあります/).waitFor();
  await page.locator('#add').click();
  await page.locator('#title').fill('追加');
  await page.locator('#save').click();
  await page.locator('#list button[aria-current=true]', { hasText: '追加' }).waitFor();
});

test('先行タスクは閉じて始まり、完了済みを候補に出さずに関係を残す', async (t) => {
  const { page, stored, open } = await workspace(t);
  await open('/tasks?projectId=PROJECT-a&planId=PLAN-1&taskId=TASK-a1');
  const box = page.locator('#dependency-box');
  const summary = box.locator(':scope > summary');
  await summary.waitFor();
  assert.equal(await box.getAttribute('open'), null);
  assert.match(await summary.innerText(), /選択 1件[\s\S]*完了済みの先行タスク 1件/);
  await summary.press('Enter');
  const kept = page.locator('#dependency-kept');
  assert.match(await kept.innerText(), /完了した準備 TASK-a0/);
  assert.match(await kept.innerText(), /外すには.*「未着手」に戻して保存/);
  const candidates = page.locator('#dependencies input');
  assert.deepEqual(
    await candidates.evaluateAll((items) => items.map((item) => item.value)),
    ['TASK-a2', 'TASK-a3', 'TASK-a4', 'TASK-a5'],
  );
  await page.locator('#dependencies input[value=TASK-a3]').check();
  assert.match(await summary.innerText(), /選択 2件/);
  // 閉じても選択を失わない。
  await summary.press('Space');
  await summary.press('Space');
  await page.locator('#save').click();
  await page.locator('#message').filter({ hasText: '保存しました' }).waitFor();
  assert.deepEqual(stored()[1].dependsOn, ['TASK-a0', 'TASK-a2', 'TASK-a3']);
  await page.locator('#dependencies input[value=TASK-a2]').uncheck();
  await page.locator('#dependencies input[value=TASK-a3]').uncheck();
  await page.locator('#save').click();
  await page.locator('#dependency-count').filter({ hasText: '選択 0件' }).waitFor();
  await page.locator('#message').filter({ hasText: '保存しました' }).waitFor();
  assert.deepEqual(stored()[1].dependsOn, ['TASK-a0']);
  // 欄内の案内どおりに操作すると、完了済みの先行タスクを外せる。
  await tab(page, /^完了/).click();
  await page.locator('#list button', { hasText: '完了した準備' }).click();
  await page.locator('#status').selectOption('pending');
  await page.locator('#save').click();
  await page.locator('#message').filter({ hasText: 'タブに移りました' }).waitFor();
  await tab(page, active).click();
  await page.locator('#list button', { hasText: '未着手の作業' }).click();
  assert.ok(await kept.isHidden());
  await page.locator('#dependencies input[value=TASK-a0]').uncheck();
  await page.locator('#save').click();
  await page.locator('#message').filter({ hasText: '保存しました' }).waitFor();
  assert.deepEqual(stored()[1].dependsOn, []);
});

test('完了済みの先行タスクが多くても候補を押し出さず、中断中の外し方も案内する', async (t) => {
  const done = Array.from({ length: 40 }, (_, i) => [i % 9 ? '完了 ' + i : long, 'done']);
  const paused = { checkpoint: { checked: [], remaining: ['確認'] } };
  const dependsOn = done.map((_, i) => 'TASK-a' + i);
  const tasks = make('a', [
    ...done,
    ['中断した作業', 'in_progress', { ...paused, dependsOn }],
    ['候補の作業', 'pending'],
  ]);
  const { page, stored, open } = await workspace(t, tasks);
  await open('/tasks?projectId=PROJECT-a&planId=PLAN-1&taskId=TASK-a40');
  await page.locator('#dependency-box > summary').click();
  const finished = page.locator('#dependency-finished');
  assert.equal(await finished.locator('li').count(), 40);
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok((await finished.boundingBox()).height <= 200);
    assert.ok(await fits(page));
  }
  // 上限を超えた分は、キーボードだけで最後まで読める。
  await page.locator('#dependency-box > summary').focus();
  await page.keyboard.press('Tab');
  assert.ok(await finished.evaluate((el) => el === el.ownerDocument.activeElement));
  await page.keyboard.press('End');
  await finished.locator('li').last().waitFor();
  await page.waitForFunction(() => {
    const list = globalThis.document.querySelector('#dependency-finished');
    return list.scrollTop + list.clientHeight >= list.scrollHeight - 2;
  });
  await readable(page, '#dependency-box');
  // 案内どおり、中断中の側を再開してから「未着手」に戻す。
  assert.match(await page.locator('#dependency-kept').innerText(), /中断中なら、「中断・再開」で/);
  assert.ok(await page.locator('#status').isDisabled());
  await open('/tasks?view=pause&projectId=PROJECT-a&planId=PLAN-1&taskId=TASK-a40');
  await page.locator('#resume').click();
  await page.locator('#checkpoint').filter({ hasText: '再開時の記録' }).waitFor();
  await open('/tasks?view=list&projectId=PROJECT-a&planId=PLAN-1&taskId=TASK-a40');
  await page.locator('#status').selectOption('pending');
  await page.locator('#save').click();
  await page.locator('#message').filter({ hasText: '保存しました' }).waitFor();
  assert.equal(stored()[40].status, 'pending');
});

test('一覧の開閉は再読込でも保ち、URLで完了タスクを開くとタブと一覧を開く', async (t) => {
  const { page, open } = await workspace(t);
  await open('/tasks');
  const fold = page.locator('#list-fold');
  const summary = fold.locator(':scope > summary');
  await summary.waitFor();
  assert.notEqual(await fold.getAttribute('open'), null);
  await summary.press('Enter');
  assert.match(await summary.innerText(), /一覧[\s\S]*編集中 1件・承認待ち 1件[\s\S]*完了待ち 1件/);
  await page.locator('#title').fill('閉じても残る入力');
  await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
  await page.locator('#workspace:not([inert])').waitFor();
  assert.equal(await fold.getAttribute('open'), null);
  assert.equal(await page.locator('#title').inputValue(), '閉じても残る入力');
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#refresh').click();
  await page.waitForLoadState('load');
  await summary.waitFor();
  assert.equal(await fold.getAttribute('open'), null);
  // 完了タブを閉じた後でも、指定したタスクは見える。
  await tab(page, /^完了/).click();
  await summary.click();
  await open('/tasks?projectId=PROJECT-a&planId=PLAN-1&taskId=TASK-a0');
  await page.locator('#list button[aria-current=true]', { hasText: '完了した準備' }).waitFor();
  assert.equal(await tab(page, /^完了 1件/).getAttribute('aria-selected'), 'true');
  const saved = await page.evaluate(() => JSON.stringify({ ...globalThis.sessionStorage }));
  assert.doesNotMatch(saved, /TASK-|PROJECT-|PLAN-|作業|準備/);
});

test('0件・多数・長い名前・狭い画面・文字の拡大・明暗の設定でも読める', async (t) => {
  const many = make('a', [
    ...Array.from({ length: 60 }, (_, i) => ['項目' + i + (i % 7 ? '' : long), 'pending']),
  ]);
  const { page, open, finish } = await workspace(t, many, { width: 320, height: 800 });
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    await open('/tasks');
    await tab(page, active).waitFor();
    await page.locator('#dependency-box').evaluate((el) => (el.open = true));
    await readable(page, ['#task-tabs'], ['#task-panel'], ['#dependency-box'], ['#counts']);
  }
  assert.ok(await fits(page));
  await tab(page, '完了 0件').click();
  await page.getByText(/「完了」のタスクはありません。.*60件あります/).waitFor();
  await page.locator('html').evaluate((el) => (el.style.fontSize = '32px'));
  for (const id of ['task-tabs', 'task-panel', 'dependency-box'])
    assert.ok(await page.locator('#' + id).evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await open('/');
  await tab(page, active).waitFor();
  await readable(page, ['.home-grid']);
  assert.ok(await fits(page));
  await page.getByRole('button', { name: '全60件を表示' }).click();
  assert.equal(await page.locator('tbody tr').count(), 60);
  for (const { id } of many) finish(id);
  await open('/implementation-chat');
  await page.getByText(/完了していないタスクはありません/).waitFor();
  assert.ok(await page.locator('#workspace').isHidden());
});

test('ダッシュボードは検索・状態・開閉・案件の切り替えでタブの対応を保つ', async (t) => {
  const { page, open } = await workspace(t);
  await open('/');
  const names = page.locator('tbody a');
  const summary = page.locator('#home-tasks > .fold > summary');
  await summary.press('Enter');
  assert.equal(await names.first().isVisible(), false);
  assert.match(await summary.innerText(), /一覧[\s\S]*承認待ち 1件/);
  assert.doesNotMatch(await summary.innerText(), /5件/);
  await page.getByRole('heading', { name: /^未着手・作業中・承認待ちの\s?一覧$/ }).waitFor();
  await page.getByLabel('タスクを検索').fill('完了した');
  await page.getByText('条件に一致するタスクはありません。').waitFor();
  assert.match(await summary.innerText(), /条件に一致 0件/);
  await page.getByText(/「完了」タブに条件に一致するタスクが1件あります/).waitFor();
  await page.getByRole('button', { name: '「完了」タブを表示' }).click();
  assert.deepEqual(await names.allTextContents(), ['完了した準備']);
  await page.getByLabel('タスクを検索').fill('');
  const filter = page.getByLabel('状態でフィルター');
  await filter.selectOption('paused');
  assert.equal(await tab(page, active).getAttribute('aria-selected'), 'true');
  assert.deepEqual(await names.allTextContents(), ['中断した作業']);
  assert.ok(await names.first().isVisible());
  await tab(page, active).press('End');
  assert.equal(await filter.inputValue(), '');
  assert.deepEqual(await names.allTextContents(), ['完了した準備']);
  // 画面に戻ったときの再確認では、見ていたタブを保つ。
  await page.evaluate(() =>
    globalThis.document.dispatchEvent(new globalThis.Event('ach:project-resync')),
  );
  await page.locator('#app-nav[data-project-state=ready]').waitFor();
  await names.first().waitFor();
  assert.deepEqual(await names.allTextContents(), ['完了した準備']);
  await page.locator('#app-project').selectOption('PROJECT-b');
  // 閉じた状態は案件に関係なく保つ。件数はタブで分かる。
  await tab(page, /^完了 1件/).waitFor();
  await page.getByRole('heading', { name: /^未着手.*の\s?一覧$/ }).waitFor();
  await summary.click();
  await names.filter({ hasText: '別案件の作業' }).waitFor();
  assert.equal(await tab(page, active).getAttribute('aria-selected'), 'true');
  assert.equal(await tab(page, /^完了/).innerText(), '完了 1件');
});

test('送信内容には選んだタスクだけを並べ、完了後も選択を替えない', async (t) => {
  const { page, open, finish } = await workspace(t);
  await open('/implementation-chat');
  const $ = (id) => page.locator('#' + id);
  const options = (id) => $(id).locator('option').allTextContents();
  const chosen = page.locator('#sources [data-kind="タスク"] label:has(input):visible');
  const summary = page.locator('#extras > summary');
  await $('workspace').waitFor();
  // 先頭の完了タスクは選ばず、一覧にも出さない。
  assert.equal(await $('task').inputValue(), 'TASK-a1');
  assert.equal((await options('task')).length, 5);
  assert.ok((await options('task')).every((text) => !text.includes('完了した準備')));
  for (const mode of ['consult', 'implement']) {
    await $(mode).click();
    if (!(await $('sources').isVisible())) await summary.click();
    if (mode === 'implement') {
      assert.equal(await chosen.count(), 0);
      await $('task-note').getByText(/追加で送るタスクは選択していません/).waitFor();
      assert.ok(await $('add-task').isDisabled());
      await $('task-choice').selectOption('TASK-a1');
      await $('add-task').press('Enter');
    }
    assert.deepEqual(await chosen.locator('b').allTextContents(), ['未着手の作業']);
    assert.ok((await options('task-choice')).every((text) => !/完了した準備|未着手の作業/.test(text)));
    // 最初は空の項目で、選んでも「追加」を押すまでは送信内容に入らない。
    assert.equal(await page.getByLabel('追加するタスク').inputValue(), '');
    assert.equal((await options('task-choice'))[0], '選んでください');
    assert.ok(await $('add-task').isDisabled());
    await $('task-choice').selectOption('TASK-a2');
    assert.equal(await chosen.count(), 1);
    await $('task-hint').getByText(/まだ追加していません/).waitFor();
    await $('add-task').click();
    assert.deepEqual(await chosen.locator('b').allTextContents(), ['未着手の作業', '作業中の作業']);
    await summary.filter({ hasText: '2件' }).waitFor();
    // 閉じても選択と件数を保つ。
    const group = page.locator('#sources [data-kind="タスク"]');
    await group.locator(':scope > summary').click();
    assert.match(await group.innerText(), /2件を選択中/);
    await group.locator(':scope > summary').click();
    await chosen.filter({ hasText: '作業中の作業' }).locator('input').press('Space');
    assert.equal(await chosen.count(), 1);
    assert.ok(await $('task-choice').evaluate((el) => el === el.ownerDocument.activeElement));
    assert.equal(await $('task-choice').inputValue(), '');
    assert.ok(await $('add-task').isDisabled());
  }
  await $('request').fill('残す依頼');
  await $('task-choice').selectOption('TASK-a2');
  await $('add-task').click();
  finish('TASK-a1');
  finish('TASK-a2');
  await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
  await $('task-state').getByText(/このタスクは完了しています/).waitFor();
  assert.equal(await $('task').inputValue(), 'TASK-a1');
  assert.equal(await $('request').inputValue(), '残す依頼');
  assert.deepEqual(await chosen.locator('b').allTextContents(), ['未着手の作業', '作業中の作業']);
  for (const text of await chosen.allInnerTexts()) assert.match(text, /完了/);
  // 追加したタスクが完了した後に外しても、候補欄は空白にならない。
  await chosen.filter({ hasText: '作業中の作業' }).locator('input').press('Space');
  assert.equal(
    await $('task-choice').evaluate((el) => el.selectedOptions[0]?.textContent),
    '選んでください',
  );
  assert.ok((await options('task-choice')).every((text) => !text.includes('作業中の作業')));
  await readable(page, ['#extras'], ['#target-bar']);
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await fits(page));
  }
  page.once('dialog', (dialog) => dialog.accept());
  await $('task').selectOption('TASK-a5');
  await $('workspace').waitFor();
  assert.ok((await options('task')).every((text) => !text.includes('未着手の作業')));
  assert.ok(await fits(page));
});

test('前のタスクの遅い応答と、切り替え前の案件のタスクを、送信内容と候補に混ぜない', async (t) => {
  const { page, open } = await workspace(t);
  await open('/implementation-chat');
  const $ = (id) => page.locator('#' + id);
  const chosen = page.locator('#sources input:checked');
  const values = () => chosen.evaluateAll((items) => items.map((item) => item.value));
  await $('workspace').waitFor();
  const held = Promise.withResolvers();
  await page.route(
    '**/api/ai-rules/instructions?tracked',
    async (route) => {
      const response = await route.fetch();
      held.resolve(() => route.fulfill({ response }));
    },
    { times: 1 },
  );
  // 同じページのままタスクを替え、替えた後に前のタスクの応答を届ける。
  await $('reload').click();
  const release = await held.promise;
  await $('task').selectOption('TASK-a2');
  await $('workspace').waitFor();
  const late = page.waitForEvent('requestfinished', (request) => request.url().endsWith('?tracked'));
  await release();
  await late;
  // 混ざる場合に描画が終わるまで待つ。届いた応答を捨てたことは、画面に変化として出ない。
  await page.waitForTimeout(300);
  assert.equal(await $('task').inputValue(), 'TASK-a2');
  assert.deepEqual(await values(), ['TASK-a2']);
  const row = page.locator('#sources label', { has: page.locator('input[value="TASK-a2"]') });
  assert.match(await row.textContent(), /現在のタスク · TASK-a2/);
  assert.equal(await page.locator('#sources label').getByText('現在のタスク · TASK-').count(), 1);
  assert.match(await page.locator('#extras > summary').innerText(), /作業中の作業/);
  // 案件の切り替えはページを読み直す。遅い応答との重なりは単体試験で確かめる。
  await page.locator('#app-project').selectOption('PROJECT-b');
  await $('task').locator('option', { hasText: '別案件の作業' }).waitFor({ state: 'attached' });
  await $('workspace').waitFor();
  const text = await page.locator('main').evaluate((el) => el.textContent);
  assert.match(text, /別案件の作業/);
  assert.doesNotMatch(text, /未着手の作業|作業中の作業|中断した作業/);
});

test('完了率は画面間で一致し、円と棒を完了の色で示す', async (t) => {
  const eight = make('a', Array.from({ length: 8 }, (_, i) => ['項目' + i, i < 3 ? 'done' : 'pending']));
  const { page, open } = await workspace(t, eight);
  await open('/');
  const ring = page.getByRole('progressbar', { name: 'タスク完了率' });
  await ring.waitFor();
  assert.equal(await ring.getAttribute('aria-valuenow'), '37');
  const [drawn, done] = await ring.locator('canvas').evaluate((canvas) => {
    // 円の右端は 25% の位置にあり、37% なら塗られている。
    const pixel = canvas.getContext('2d').getImageData(285, 150, 1, 1).data;
    const hex = '#' + [...pixel.slice(0, 3)].map((v) => v.toString(16).padStart(2, '0')).join('');
    return [hex, globalThis.getComputedStyle(canvas).getPropertyValue('--task-done-line').trim()];
  });
  assert.equal(drawn, done);
  await open('/tasks');
  await page.locator('#summary').getByText('完了 3 / 8 件（37%）').waitFor();
  const bar = page.getByRole('progressbar', { name: '完了率' });
  const rgb = [1, 3, 5].map((i) => parseInt(done.slice(i, i + 2), 16)).join(', ');
  assert.equal(
    await bar.evaluate((el) => globalThis.getComputedStyle(el).accentColor),
    'rgb(' + rgb + ')',
  );
});
