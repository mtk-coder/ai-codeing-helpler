import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { setup, launch, patch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { change } from '../../app/services/projects/registry.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { upsertRecord } from '../../app/core/trace.mjs';
import { browserTest } from '../helpers/browser-test.mjs';
import { reviewPage, reviewWorkspace, taskRecords } from '../helpers/review-browser.mjs';

test('専用観点表を保存して明示検査し、項目変更後の再確認とプロジェクト分離を確認する', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const { url, request } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const browserContext = await browser.newContext({ viewport: { width: 320, height: 720 } });
  const page = await browserContext.newPage();
  page.setDefaultTimeout(6000);
  // 配信側の統合前もページだけ補い、API は実サーバーで検証する。
  const integrated = (await request('/shared/nav.js')).ok;
  if (!integrated) {
    const root = new URL('../../front/pages/security/', import.meta.url);
    for (const file of ['security.html', 'ui.js', 'ui.css']) {
      const path = file === 'security.html' ? '/security' : '/static/pages/security/' + file;
      await page.route(url.origin + path, (route) =>
        route.fulfill({
          body: readFileSync(new URL(file, root)),
          contentType: file.endsWith('js')
            ? 'text/javascript'
            : file.endsWith('css')
              ? 'text/css'
              : 'text/html; charset=utf-8',
        }),
      );
    }
    await page.route('**/shared/nav.css', (route) => route.fulfill({ status: 204 }));
    await page.route('**/shared/nav.js', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `import { api } from '/static/api/client.js';
        const nav = document.getElementById('app-nav');
        const data = await api('/api/projects',{cache:'no-store'});
        nav.dataset.activeProjectId = data.activeProjectId ?? '';
        nav.dataset.projectState = 'ready';
        nav.dispatchEvent(new Event('ach:project-state',{bubbles:true}));`,
      }),
    );
  }
  let inspections = 0;
  let leaked = false;
  const marker = 'synthetic-482';
  const check = (text) => {
    if (text.includes(marker) || text.includes(url.hash.slice(1))) leaked = true;
  };
  page.on('console', (msg) => check(msg.text()));
  page.on('pageerror', (error) => check(error.message));
  page.on('request', (req) => {
    check(req.url().split('#')[0]);
    if (
      req.method() === 'POST' &&
      req.url().endsWith('/api/security') &&
      req.postDataJSON().action === 'inspect'
    )
      inspections++;
  });
  const field = (id) => page.locator('#' + id);
  await page.goto(url.origin + '/security' + url.hash);
  await field('choose').waitFor();
  updateProjects(c, (db) => {
    change(db, { action: 'create', name: '別案件', directory: aux });
    change(db, { action: 'create', name: '検査用', directory: repo });
    upsertRecord(db.projects[1], {
      id: 'CHANGE-demo',
      title: '設定更新',
      digest: 'a'.repeat(64),
      status: 'proposed',
    });
  });
  await page.reload();
  if (integrated)
    await page
      .locator('#app-nav a[aria-current="page"]')
      .filter({ hasText: 'セキュリティ' })
      .waitFor({state:'attached'});
  await field('name').fill('設定の点検');
  await page.getByRole('checkbox').first().check();
  await page.getByRole('checkbox').last().check();
  await field('save').press('Enter');
  await page.getByText('観点表を保存しました。').waitFor();
  await field('target').selectOption('CHANGE-demo');
  await field('add').click();
  await page.locator('.path').first().fill('app.js');
  await page.locator('textarea').first().fill('updateUser();');
  await page.locator('.path').last().fill('log.js');
  await page
    .locator('textarea')
    .last()
    .fill('console.log({token:"' + marker + '"});');
  await page.locator('.line').last().fill('9');
  await verifyOnFocus(page);
  assert.equal(await field('target').inputValue(), 'CHANGE-demo');
  assert.ok(await field('table').inputValue());
  assert.equal(await page.locator('.path').first().inputValue(), 'app.js');
  assert.equal(await page.locator('.path').last().inputValue(), 'log.js');
  assert.equal(await page.locator('.line').last().inputValue(), '9');
  assert.equal(await page.locator('textarea').count(), 2);
  assert.ok((await page.locator('textarea').last().inputValue()).includes(marker));
  assert.equal(inspections, 0);
  await page.locator('.line').last().press('Enter');
  assert.equal(inspections, 0);
  await page.keyboard.press('Tab');
  assert.ok(
    await page
      .locator('textarea')
      .last()
      .evaluate((node) => node === node.ownerDocument.activeElement),
  );
  await field('inspect').press('Space');
  await page.getByText('log.js（9 行目）').waitFor();
  assert.equal(inspections, 1);
  assert.equal(await page.locator('textarea').inputValue(), '');
  assert.match(await field('results').innerText(), /現在の変更案の検査結果.*候補 2 件（解決は未確認）/);
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  await page.getByRole('checkbox').first().uncheck();
  assert.ok(await field('inspect').isDisabled());
  await field('save').click();
  await page.getByText(/要再確認.*候補 2 件/).waitFor();
  // 検査 POST がサーバーに届く直前に、別クライアントが同じ表を編集する。
  const tableId = await field('table').inputValue();
  const before = await (await request('/api/security')).json();
  const changed = Promise.withResolvers();
  const editBeforeSave = async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await request('/api/security', {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: before.projectId,
        action: 'update',
        tableId,
        name: '設定の点検',
        items: ['permission'],
      }),
    });
    changed.resolve(response.status);
    await route.continue();
  };
  await page.route('**/api/security', editBeforeSave);
  await page.locator('.path').fill('log.js');
  await page.locator('textarea').fill('console.log({token:"' + marker + '"});');
  await field('inspect').click();
  await page.getByText(/確認項目と変更案を確認して再検査/).waitFor();
  assert.equal(await changed.promise, 200);
  await page.unroute('**/api/security', editBeforeSave);
  const after = await (await request('/api/security')).json();
  assert.deepEqual(
    after.results.map((r) => r.id),
    before.results.map((r) => r.id),
  );
  assert.equal(await page.locator('textarea').count(), 0);
  await field('retry').click();
  await field('table').selectOption(tableId);
  await field('target').selectOption('CHANGE-demo');
  assert.ok(await page.getByRole('checkbox').first().isChecked());
  assert.equal(inspections, 2);
  await page.locator('.path').fill('app.js');
  await page.locator('textarea').fill('updateUser();');
  await field('inspect').click();
  await page.getByText(/現在の変更案の検査結果.*候補 1 件/).waitFor();
  assert.equal(inspections, 3);
  assert.equal(await page.locator('#results details').count(), 2);
  await verifyChangeRace(page, c, marker, tableId, () => inspections);
  // 同じ ID の案の内容変更、表の項目変更、照合失敗のいずれでも復元しない。
  for (const reason of ['change', 'table', 'error']) {
    await field('table').selectOption(tableId);
    await field('target').selectOption('CHANGE-demo');
    await page.locator('.path').fill('sample.js');
    await page.locator('textarea').fill(marker);
    if (reason === 'error') {
      await page.route(
        '**/api/security',
        (route) => route.fulfill({ status: 409, json: { error: marker } }),
        { times: 1 },
      );
    } else {
      updateProjects(c, (db) => {
        const project = db.projects[1];
        if (reason === 'change')
          project.records.find((row) => row.id === 'CHANGE-demo').digest = 'b'.repeat(64);
        else project.security.tables[0].items = ['secretLog'];
      });
    }
    await page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
    if (reason === 'error') {
      await field('retry').click();
    }
    await field('workspace').waitFor();
    assert.equal(await page.locator('textarea').inputValue(), '');
    assert.equal(await page.locator('.path').inputValue(), '');
    assert.equal(inspections, 4);
  }
  await field('table').selectOption(tableId);
  await field('remove').click();
  await page.keyboard.press('Escape');
  await field('remove').click();
  await field('confirm-delete').click();
  await page.getByText('観点表を削除しました。').waitFor();
  assert.match(await field('results').innerText(), /設定の点検/);
  check(readFileSync(join(c.dir, 'projects.json'), 'utf8'));
  check(
    await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage, globalThis.document.body.innerText]),
    ),
  );
  assert.equal(leaked, false);
  await page.locator('textarea').fill(marker);
  if (integrated) {
    const pending = Promise.withResolvers();
    const pauseSwitch = async (route) => {
      if (route.request().method() === 'POST') {
        await pending.promise;
      }
      await route.continue();
    };
    await page.route('**/api/projects', pauseSwitch);
    const received = page.waitForRequest(
      (req) => req.method() === 'POST' && req.url().endsWith('/api/projects'),
    );
    page.once('dialog', dialog => dialog.accept());
    await field('app-project').selectOption({ index: 0 });
    await received;
    try {
      assert.equal(await field('app-nav').getAttribute('data-project-state'), 'switching');
      assert.equal(await field('app-nav').getAttribute('data-active-project-id'), '');
      assert.ok(await field('workspace').isHidden());
      assert.equal(await page.locator('textarea').count(), 0);
    } finally {
      pending.resolve();
    }
  } else {
    updateProjects(c, (db) => change(db, { action: 'switch', id: db.projects[0].id }));
    await page.reload();
  }
  await page.getByText('検査履歴はありません。').waitFor();
  assert.match(await field('project').innerText(), /別案件/);
  assert.equal(leaked, false);
  assert.equal(await field('target').locator('option').count(), 1);
  assert.equal(await page.locator('textarea').inputValue(), '');
  assert.doesNotMatch(await page.locator('main').innerText(), /設定の点検|CHANGE-demo/);
  await page.route(
    '**/api/security',
    (route) => route.fulfill({ status: 409, json: { error: marker } }),
    { times: 1 },
  );
  await page.reload();
  await field('retry').waitFor();
  check(await page.locator('main').innerText());
  assert.equal(leaked, false);
  if (integrated) {
    // 通知のない別クライアントで切替済み。再試行で本文だけを更新しない。
    updateProjects(c, (db) => change(db, { action: 'switch', id: db.projects[1].id }));
  }
  await field('retry').click();
  if (integrated) {
    await field('project').filter({ hasText: '検査用' }).waitFor();
    assert.ok(
      (await field('project').innerText()).includes(await field('app-project').inputValue()),
    );
    await field('app-project').selectOption({ index: 0 });
  }
  await page.getByText('検査履歴はありません。').waitFor();
  if (integrated) await verifyNavigation(page, url, marker);
  assert.equal(leaked, false);
  assert.equal(inspections, 4);
});

browserTest('一部だけの検査と再提案では指摘を消さず、工程確認から履歴へ進んで解消できる', async (t) => {
  const { repo, aux, registry, launch: start } = reviewWorkspace(t);
  const plan = { stepId: null, planId: 'PLAN-1', dependsOn: [], specIds: [] };
  const task = { id: 'TASK-1', title: '更新', status: 'pending', ...plan };
  updateProjects(registry, (db) => {
    db.activeProjectId = 'PROJECT-1';
    db.projects.push({
      id: 'PROJECT-1',
      name: '試験案件',
      directory: repo,
      ...taskRecords([task]),
      checklists: [
        {
          id: 'CHECKLIST-1',
          purpose: 'implementation',
          title: '確認',
          items: [{ id: 'ITEM-1', text: '範囲' }],
        },
      ],
      aiRules: {
        instructions: [
          {
            id: 'INSTRUCTION-1',
            taskId: task.id,
            ai: 'Codex',
            instruction: '更新',
            policy: { allowedPaths: ['note.txt'], deniedPaths: [], maxFiles: 1, maxLines: 4 },
          },
        ],
      },
    });
  });
  const { url } = await start();
  const page = await reviewPage(t, { viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  const at = (id) => page.locator('#' + id);
  const open = async (path) => {
    await page.goto(url.origin + path + url.hash);
    await page.locator('#app-nav[data-project-state=ready]').waitFor();
    await page.waitForLoadState('networkidle');
  };
  async function propose(text, name) {
    await open('/review?view=proposal');
    await at('patch-file').setInputFiles(patch(aux, repo, 'initial\n', text, name));
    await at('reasons').fill('処理を更新');
    await at('propose-ai').click();
    await page.locator('#ai-review input').waitFor();
  }
  async function scan(path, line, code) {
    await open('/security?view=scan');
    await at('table').selectOption({ index: 1 });
    await at('target').selectOption({ index: 1 });
    await page.locator('#blocks .path').fill(path);
    await page.locator('#blocks .line').fill(line);
    await page.locator('#blocks textarea').fill(code);
    await at('inspect').click();
    await page.getByText('検査しました。').waitFor();
  }
  const note = () => at('results-note').textContent();
  async function gate() {
    await open('/tasks?view=list');
    await at('check-phase').click();
    const phase = page.locator('#phase-results details', { hasText: 'セキュリティ' });
    await phase.locator(':scope > summary').click();
    return phase;
  }
  await open('/review?view=impact');
  await at('targets').fill('note.txt');
  await at('analyze').click();
  await at('impact').filter({ hasText: '直接変更' }).waitFor();
  await propose('first\n', 'first.diff');
  await open('/security?view=tables');
  await at('name').fill('点検');
  for (const box of await page.getByRole('checkbox').all()) await box.check();
  await at('save').click();
  await page.getByText('観点表を保存しました。').waitFor();

  // 同じコードを2行目からだけ検査しても、複数行にまたがる指摘は残る。
  await scan('note.txt', '1', 'console.log(\n  token\n);');
  assert.equal(await note(), '最新の検査で指摘の候補あり 1件');
  await scan('note.txt', '2', '  token\n);');
  const earlier = '以前の検査に未確認の指摘か要再確認あり 1件';
  assert.equal(await note(), earlier);
  assert.match(await at('outcome').innerText(), /今回のほか（全変更案の合計）：指摘あり 1件/);
  assert.match(await (await gate()).innerText(), /失敗 1件、未確認 1件、確認済み 1件/);

  // 再提案した後に別のファイルだけを検査しても、以前の指摘は残る。
  await propose('second\n', 'second.diff');
  await scan('other.js', '1', 'const a = 1;');
  assert.equal(await note(), earlier);
  // 検査した場所で残りが分かり、キーボードだけで該当の記録へ移れる。
  const outcome = page.getByRole('status').and(at('outcome'));
  const text = await outcome.innerText();
  assert.match(text, /^今回のほかに、確認が必要な記録が残っています/);
  assert.match(text, /今回の検査：指摘の候補なし/);
  assert.match(text, /今回のほか（全変更案の合計）：指摘あり 1件/);
  assert.ok(await outcome.evaluate((node) => node === node.ownerDocument.activeElement));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const reached = page.locator('#results > details[open] > summary:focus');
  assert.match(await reached.innerText(), /再提案前の変更案に残る指摘/);
  assert.equal(new URL(page.url()).searchParams.get('view'), 'history');
  await reached.locator('..').getByRole('button', { name: '確認済みにする' }).click();
  await at('cancel-confirm').click();
  await page.goBack();
  await outcome.getByText('今回の検査').waitFor();
  await at('target').selectOption('');
  assert.equal(await outcome.textContent(), '');
  const phase = await gate();
  assert.match(await phase.innerText(), /失敗 1件、未確認 1件、確認済み 1件/);
  await phase.getByRole('link', { name: '検査履歴で確認' }).click();
  await at('results').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('view'), 'history');
  const entry = page.locator('#results > details', { hasText: '再提案前の変更案に残る指摘' });
  await entry.locator(':scope > summary').click();
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await entry.getByRole('button', { name: '確認済みにする' }).click();
    const text = await at('confirm-dialog').innerText();
    assert.match(text, /取り消す操作はありません/);
    assert.match(text, /note\.txt（2 行目）/);
    assert.match(text, /現在の変更案で検査していません：note\.txt/);
    const box = await at('confirm-dialog').boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.height <= 800);
    if (width === 360) await page.keyboard.press('Escape');
  }
  await at('accept-confirm').click();
  await page.getByText('記録を確認済みにしました。').waitFor();
  assert.equal(await note(), '');
  assert.match(await (await gate()).innerText(), /セキュリティ\s未確認 1件、確認済み 2件/);
});

browserTest('検査の直後に、今回のほかに残る記録とその開き方がスクロールせずに分かる', async (t) => {
  const { repo, registry, launch: start } = reviewWorkspace(t);
  updateProjects(registry, (db) => {
    change(db, { action: 'create', name: '試験案件', directory: repo });
    upsertRecord(db.projects[0], {
      id: 'CHANGE-demo',
      title: '設定更新',
      digest: 'a'.repeat(64),
      status: 'proposed',
    });
  });
  const { url, request } = await start();
  const { projectId } = await (await request('/api/security')).json();
  async function post(body) {
    const response = await request('/api/security', { projectId, ...body });
    assert.equal(response.status, 200);
    return response.json();
  }
  const tables = [];
  for (const name of ['表1', '表2'])
    tables.push((await post({ action: 'create', name, items: ['permission'] })).id);
  const risky = 'updateUser();';
  const save = (i) =>
    post({
      action: 'inspect',
      tableId: tables[i % 2],
      changeId: 'CHANGE-demo',
      blocks: [{ path: 'file' + i + '.js', startLine: 1, code: risky }],
    });
  const page = await reviewPage(t, { viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(15000);
  const at = (id) => page.locator('#' + id);
  const outcome = at('outcome');
  async function enter(code, path = 'sample.js') {
    await at('table').selectOption(tables[0]);
    await page.locator('#blocks .path').fill(path);
    await page.locator('#blocks textarea').fill(code);
  }
  async function scan(width, code) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url.origin + '/security?view=scan' + url.hash);
    await page.reload();
    await page.locator('#app-nav[data-project-state=ready]').waitFor();
    await page.waitForLoadState('networkidle');
    await at('target').selectOption('CHANGE-demo');
    await enter(code);
    await at('inspect').click();
    await outcome.getByText('今回の検査').waitFor();
  }
  // 動かさずに測る。案内の先頭からボタンの下端までが画面内に入る。
  async function visible(width) {
    for (const part of [outcome, ...(await at('outcome-actions').locator('button').all())]) {
      const box = await part.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width);
      assert.ok(box.y >= 0 && box.y + box.height <= 800);
    }
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
  }
  const note = () => at('results-note').textContent();

  // 表2に残る指摘は見出しでは「最新の検査」のため、案内で「以前の検査」と呼ばない。
  await save(1);
  for (const width of [1280, 360]) {
    await scan(width, 'const a = 1;');
    await visible(width);
    assert.equal(await note(), '最新の検査で指摘の候補あり 1件');
    assert.match(await outcome.innerText(), /今回のほか（全変更案の合計）：指摘あり 1件/);
    assert.doesNotMatch(await page.locator('main').innerText(), /以前の検査/);
    await at('outcome-actions').getByRole('button', { name: '残っている記録を開く' }).waitFor();
  }

  // 複数残っているときは、件数と、開くのが一番新しい1件であることを示す。
  for (let i = 2; i <= 11; i++) await save(i);
  const last = await save(13);
  const others = 12;
  for (const width of [1280, 360]) {
    await scan(width, risky);
    await visible(width);
    assert.match(
      await note(),
      new RegExp('候補あり 2件・以前の検査に未確認の指摘か要再確認あり ' + (others - 1) + '件'),
    );
    assert.match(
      await outcome.innerText(),
      new RegExp('今回のほか（全変更案の合計）：指摘あり ' + others + '件'),
    );
    const name = '残っている' + others + '件のうち、一番新しい記録を開く';
    if (width === 1280) {
      await at('outcome-actions').getByRole('button', { name }).click();
      const entry = page.locator('#results > details:has(> summary:focus)');
      assert.match(await entry.innerText(), new RegExp(last.id));
    } else await at('outcome-actions').getByRole('button', { name }).waitFor();
  }

  // 送信しなかったときは前回の結果を消す。
  await enter(risky, '../x');
  await at('inspect').click();
  await at('message').getByText('相対パスとコードを確認してください').waitFor();
  assert.equal(await outcome.textContent(), '');
  assert.equal(await at('outcome-actions').locator('button').count(), 0);

  // 応答待ち中に別のタブへ移って戻っても、結果と案内を示す。
  const sent = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/api/security', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    sent.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  await enter(risky);
  await at('inspect').click();
  await sent.promise;
  await page.evaluate(() => {
    for (const hidden of [true, false]) {
      Object.defineProperty(globalThis.document, 'hidden', { configurable: true, value: hidden });
      globalThis.document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  release.resolve();
  await outcome.getByText('今回の検査：指摘の候補 1件').waitFor();
  await at('message').getByText('検査しました。').waitFor();
  await visible(360);
});

async function verifyOnFocus(page) {
  // Headless Shell ではタブを切り替えてもフォーカスが残る。復帰通知だけを模擬し、
  // 照合中の非表示と実サーバーの応答、照合後の再表示を順に確認する。
  const verified = page.waitForResponse(
    (response) => response.request().method() === 'GET' && response.url().endsWith('/api/security'),
  );
  const hidden = await page.evaluate(() => {
    globalThis.dispatchEvent(new Event('focus'));
    return globalThis.document.getElementById('workspace').hidden;
  });
  assert.ok(hidden);
  assert.equal((await verified).status(), 200);
  await page.locator('#workspace').waitFor();
}

async function verifyChangeRace(page, c, marker, tableId, count) {
  const file = join(c.dir, 'projects.json');
  const field = (id) => page.locator('#' + id);
  const contents = () => readFileSync(file);
  for (const phase of ['restore', 'before', 'saving']) {
    await field('table').selectOption(tableId);
    await field('target').selectOption('CHANGE-demo');
    await page.locator('.path').fill('sample.js');
    await page.locator('textarea').fill(marker);
    let snapshot;
    const changeVersion = (digit) => {
      updateProjects(c, (db) => {
        db.projects[1].records.find((row) => row.id === 'CHANGE-demo').digest = digit.repeat(64);
      });
      snapshot = contents();
    };
    if (phase === 'restore') {
      await page.route(
        '**/api/security',
        async (route) => {
          const response = await route.fetch();
          changeVersion('c');
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      await verifyOnFocus(page);
    } else if (phase === 'before') {
      changeVersion('d');
      await field('inspect').click();
      await page.getByText(/変更案の版が変わった/).waitFor();
      await field('retry').click();
    } else {
      const race = async (route) => {
        if (route.request().method() === 'POST') changeVersion('e');
        await route.continue();
      };
      await page.route('**/api/security', race);
      const response = page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith('/api/security'),
      );
      await field('inspect').click();
      assert.equal((await response).status(), 409);
      await page.unroute('**/api/security', race);
      await field('retry').click();
    }
    await field('workspace').waitFor();
    assert.ok(snapshot && contents().equals(snapshot));
    assert.equal(await page.locator('#results details').count(), 2);
    assert.equal(count(), phase === 'saving' ? 4 : 3);
    assert.ok(!(await page.locator('textarea').inputValue()));
    assert.equal(await page.locator('.path').inputValue(), '');
  }
}

async function verifyNavigation(page, url, marker) {
  const nav = page.locator('#app-project');
  const workspace = page.locator('#workspace');
  const code = page.locator('textarea');
  const project = page.locator('#project');
  const waitForProject = async (name) => {
    await project.filter({ hasText: name }).waitFor();
    assert.equal(
      await nav.inputValue(),
      await page.locator('#app-nav').getAttribute('data-active-project-id'),
    );
    assert.ok((await project.innerText()).includes(await nav.inputValue()));
    assert.equal(await code.inputValue(), '');
  };
  // 切替だけが確定し、応答が届かなかったケース。
  await code.fill(marker);
  await page.route(
    '**/api/projects',
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  page.once('dialog', dialog => dialog.accept());
  await nav.selectOption({ index: 1 });
  await waitForProject('検査用');

  // A の履歴応答を保留し、別タブから B に切り替える。
  const other = await page.context().newPage();
  other.setDefaultTimeout(6000);
  await other.goto(url.origin + '/security' + url.hash);
  await other.locator('#workspace').waitFor();
  await page.bringToFront();
  await waitForProject('検査用');
  const delayed = page.waitForRequest((req) => req.url().endsWith('/api/security'));
  const delivered = Promise.withResolvers();
  await page.route(
    '**/api/security',
    async (route) => {
      const response = await route.fetch();
      await delivered.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
  await delayed;
  try {
    assert.ok(await workspace.isHidden());
    await other.locator('#app-project').selectOption({ index: 0 });
    await other.locator('#project').filter({ hasText: '別案件' }).waitFor();
    await waitForProject('別案件');
  } finally {
    delivered.resolve();
  }
  await other.close();
  await page.bringToFront();
  await page.evaluate(() =>
    globalThis.dispatchEvent(new globalThis.PageTransitionEvent('pageshow', { persisted: true })),
  );
  await waitForProject('別案件');
  assert.doesNotMatch(await workspace.innerText(), /設定の点検|CHANGE-demo/);

  // 切替と、その後の再取得がどちらも失敗した場合は旧入力を戻さない。
  await code.fill(marker);
  await page.route('**/api/projects', (route) =>
    route.fulfill({ status: 409, json: { error: marker } }),
  );
  page.once('dialog', dialog => dialog.accept());
  await nav.selectOption({ index: 1 });
  await page.locator('#app-nav[data-project-state=error]').waitFor();
  assert.ok(await workspace.isHidden());
  assert.equal(await code.count(), 0);
}
