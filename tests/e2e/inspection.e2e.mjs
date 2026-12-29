import { existsSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { setup, launch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { updateProjects, readProjects } from '../../app/storage/projects.mjs';
import { change } from '../../app/services/projects/registry.mjs';

test('観点表の判定、変更後の再確認、別プロジェクトへの誤保存防止', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const { url } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  page.setDefaultTimeout(6000);
  let leaked = false;
  page.on('request', (req) => {
    if (req.url().split('#')[0].includes(url.hash.slice(1))) leaked = true;
  });
  const integrated = existsSync(new URL('../../front/layouts/nav.js', import.meta.url));
  const el = (selector) => page.locator(selector);
  await page.goto(url.origin + '/inspection' + url.hash);
  await el('#projects').waitFor();
  assert.ok(
    await el('#projects').evaluate(
      (a) => a.pathname === '/projects' && a.hash === a.ownerDocument.location.hash,
    ),
  );
  updateProjects(c, (db) => change(db, { action: 'create', name: '検証', directory: repo }));
  await page.reload();
  await el('#title').waitFor();
  assert.ok(await el('#start').isDisabled());
  assert.match(await el('#hint').innerText(), /対象がありません/);
  updateProjects(c, (db) => db.projects[0].records.push({ id: 'TASK-A', title: '保存' }));
  await page.reload();
  await el('#title').fill('入力確認');
  await el('#items textarea').fill('必須項目');
  await el('#title').press('Enter');
  await el('#start:enabled').waitFor();
  await el('#start').press('Enter');
  await el('summary:focus').waitFor();
  const first = el('#history details').first();
  assert.match(await first.innerText(), /未確認 1/);
  const status = first.locator('select');
  assert.ok(await status.evaluate((s) => !s.validity.valid));
  await status.press('ArrowDown');
  await page.keyboard.press('Tab');
  await el('#history input:focus').fill('save.js:12');
  await page.keyboard.press('Tab');
  await el('#history textarea:focus').fill('空欄を拒否');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await first.getByText(/適合 1/).waitFor();
  updateProjects(c, (db) => {
    db.projects[0].records[0].title = '保存の変更';
  });
  await page.reload();
  await first.getByText(/要再確認/).waitFor();
  assert.ok(await status.isDisabled());
  assert.equal(await first.locator('textarea').inputValue(), '空欄を拒否');
  await el('#table').selectOption('');
  await first.getByRole('button', { name: /再確認用/ }).press('Enter');
  await el('#table:focus').waitFor();
  await el('#start').press('Enter');
  await el('#history details').nth(1).locator('summary').waitFor();
  assert.equal(await status.inputValue(), '');
  assert.equal(await first.locator('textarea').inputValue(), '');
  if (integrated) {
    await el('#app-nav a[aria-current="page"]').waitFor();
    assert.equal(
      await el('.filters').evaluate(
        (node) => node.ownerDocument.defaultView.getComputedStyle(node).display,
      ),
      'grid',
    );
    assert.equal(await el('html').evaluate((root) => root.scrollWidth > root.clientWidth), false);
  }
  updateProjects(c, (db) => change(db, { action: 'create', name: '別の作業', directory: aux }));
  await el('#start').click();
  if (!integrated) {
    await el('#reload').waitFor();
    assert.equal(await el('#workspace').textContent(), '');
    await el('#reload').click();
  }
  await page.locator('#project').filter({ hasText: '別の作業' }).waitFor();
  assert.equal(await el('#history details').count(), 0);
  assert.equal(readProjects(c).projects[1].inspections, undefined);
  if (integrated) {
    const id = readProjects(c).projects[0].id;
    await el('#app-project').selectOption(id);
    await el('#project').filter({ hasText: '検証' }).waitFor();
    await el('#history details').nth(1).locator('summary').waitFor();
    await page.getByRole('link', { name: 'プロジェクト管理', exact: true }).press('Enter');
    assert.ok(
      new URL(page.url()).pathname === '/projects' && new URL(page.url()).hash === url.hash,
    );
  }
  assert.ok(!leaked);
  assert.ok(await page.evaluate(() => !localStorage.length && !sessionStorage.length));
});

async function fixture(t) {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const { url } = await launch(t, repo);
  const otherId = updateProjects(c, (db) => {
    change(db, { action: 'create', name: '切替先', directory: aux });
    change(db, { action: 'create', name: '変更元', directory: repo });
    const project = db.projects[1];
    project.records.push({ id: 'TASK-A', title: '保存' }, { id: 'CHECKLIST-A', title: '旧表' });
    project.checklists = [
      {
        id: 'CHECKLIST-A',
        title: '旧表',
        purpose: 'implementation',
        items: [{ id: 'ITEM-A', text: '入力\r\n検証\n必須' }],
      },
    ];
    return db.projects[0].id;
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(6000);
  await page.goto(url.origin + '/inspection' + url.hash);
  await page.locator('#start:enabled').waitFor();
  return { page, c, otherId, url };
}

test('表名だけの保存で観点の改行コードを変更せず、再読込後も複数行を編集できる', async (t) => {
  const { page, c } = await fixture(t);
  const title = page.locator('#title');
  await title.fill('改名');
  const sent = page.waitForRequest(
    (req) => req.method() === 'POST' && req.url().endsWith('/api/inspection'),
  );
  await title.press('Enter');
  const body = (await sent).postDataJSON();
  await page.locator('#message').filter({ hasText: '保存しました。' }).waitFor();
  assert.deepEqual(body.changes, []);
  assert.equal(readProjects(c).projects[1].checklists[0].items[0].text, '入力\r\n検証\n必須');
  await page.reload();
  await page.locator('#start:enabled').waitFor();
  assert.equal(await title.inputValue(), '改名');
  assert.equal(await page.locator('#items textarea').inputValue(), '入力\n検証\n必須');
});

test(
  '判定保存の成功応答を遅延させ、別タブで切り替えた後は旧案件を復活させない',
  { timeout: 30000 },
  async (t) => {
    const { page, c, otherId, url } = await fixture(t);
    await page.locator('#start').click();
    await page.locator('#history select').selectOption('pass');
    await page.locator('#history input').fill('a.js:1');
    await page.locator('#history textarea').fill('確認済み');
    const second = await page.context().newPage();
    second.setDefaultTimeout(6000);
    const nav = existsSync(new URL('../../front/layouts/nav.js', import.meta.url));
    await second.goto(url.origin + (nav ? '/inspection' : '/projects') + url.hash);
    const held = Promise.withResolvers();
    await page.route('**/api/inspection', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      held.resolve({ route, response });
    });
    await page.locator('#history button').click();
    const { route, response } = await held.promise;
    assert.equal(response.status(), 200);
    // 別タブ通知後のナビの GET を保留し、ページが再読込される前に旧 POST を届ける。
    const refresh = Promise.withResolvers();
    if (nav)
      await page.route(
        '**/api/projects',
        (request) => {
          refresh.resolve(request);
        },
        { times: 1 },
      );
    const switched = second.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/projects'),
    );
    if (nav) await second.locator('#app-project').selectOption(otherId);
    else await second.getByRole('button', { name: '切替先', exact: true }).click();
    assert.equal((await switched).status(), 200);
    assert.equal(readProjects(c).activeProjectId, otherId);
    if (nav) {
      await refresh.promise;
      assert.ok(await page.locator('#workspace').evaluate((node) => node.inert && node.hidden));
      assert.equal(await page.locator('#project').textContent(), '');
    }
    const delivered = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/inspection'),
    );
    await route.fulfill({ response });
    await (await delivered).finished();
    await page.locator('#reload').waitFor();
    assert.equal(await page.locator('#workspace').textContent(), '');
    assert.equal(await page.locator('#project').textContent(), '');
    assert.doesNotMatch(await page.locator('#message').textContent(), /保存しました/);
    if (nav) {
      await (await refresh.promise).continue();
      await page.locator('#project').filter({ hasText: '切替先' }).waitFor();
      assert.equal(await page.locator('#history details').count(), 0);
      assert.equal(await page.locator('#title').inputValue(), '');
    }
    const db = readProjects(c);
    assert.equal(db.projects[1].inspections[0].items[0].status, 'pass');
    assert.equal(db.projects[0].inspections, undefined);
  },
);

async function supportSettingsUrl(page, url) {
  // 共通配信の導入前はサーバーへのページ要求だけクエリを外す。
  if (!existsSync(new URL('../../front/shared/attachments.js', import.meta.url)))
    await page.route('**/inspection?taskId=*', (route) =>
      route.continue({ url: url.origin + '/inspection' }),
    );
}

test('タスクの設定リンクから手動指定を保持し、解除して未設定から作成へ進む', async (t) => {
  const { page, c, url } = await fixture(t);
  updateProjects(c, (db) => {
    const project = db.projects[1];
    project.tasks = [{ id: 'TASK-A', title: '保存', planId: 'P', stepId: 'S' }];
    project.plans = [{ id: 'P', steps: [{ id: 'S', title: '確認' }] }];
  });
  await supportSettingsUrl(page, url);
  const el = (id) => page.locator('#' + id);
  await page.goto(url.origin + '/inspection?taskId=TASK-A&purpose=implementation' + url.hash);
  await el('resolution').filter({ hasText: '用途が一致する表が1件' }).waitFor();
  assert.equal(await el('task').inputValue(), 'TASK-A');
  assert.equal(await el('target').inputValue(), 'TASK-A');
  assert.equal(await el('purpose').inputValue(), 'implementation');
  assert.equal(await el('table').inputValue(), 'CHECKLIST-A');
  await page.goto(url.origin + '/inspection?taskId=TASK-A&purpose=test' + url.hash);
  await el('resolution').filter({ hasText: '未設定' }).waitFor();
  await el('new').click();
  assert.equal(await el('title').evaluate((n) => n === n.ownerDocument.activeElement), true);
  await el('purpose').selectOption('implementation');
  await el('resolution').filter({ hasText: '自動' }).waitFor();
  await el('assign').click();
  await el('resolution').filter({ hasText: '手動' }).waitFor();
  updateProjects(c, (db) => {
    db.projects[1].defaults = { checklistIds: { implementation: null } };
  });
  await page.reload();
  await el('resolution').waitFor();
  await el('purpose').selectOption('implementation');
  await el('resolution').filter({ hasText: '手動' }).waitFor();
  await el('reset').click();
  await el('resolution').filter({ hasText: '未設定' }).waitFor();
  assert.equal(await el('table').inputValue(), '');
  await el('table').selectOption('CHECKLIST-A');
  await el('stepName').click();
  await el('assignStep').click();
  await el('resolution').filter({ hasText: '工程' }).waitFor();
});

test('添付の確認と長文保存を分け、再読込後もMarkdownを表示する', async (t) => {
  const { page, c } = await fixture(t);
  const attachment = page.locator('#attachments');
  if (!existsSync(new URL('../../front/shared/attachments.js', import.meta.url))) {
    await attachment.filter({ hasText: '直接入力' }).waitFor();
    return;
  }
  const md = '**確認**\n' + '入力値を検証する。\n'.repeat(500) + '終端';
  const choose = attachment.locator('input[type=file]');
  await choose.setInputFiles({
    name: '確認.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(md),
  });
  await attachment.getByText('原本を添付').click();
  await attachment.getByRole('button', { name: 'プレビュー' }).click();
  await attachment.locator('strong').filter({ hasText: '確認' }).waitFor();
  const button = attachment.getByText('下書きに取り込む');
  page.once('dialog', (d) => d.dismiss());
  await button.click();
  const items = page.locator('#items textarea');
  assert.equal(await items.count(), 1);
  page.once('dialog', (d) => d.accept());
  await button.click();
  await items.nth(1).waitFor();
  assert.equal(await items.nth(1).inputValue(), md);
  assert.equal(readProjects(c).projects[1].checklists[0].items.length, 1);
  await page.getByRole('button', { name: '表を保存' }).click();
  await page.locator('#message').filter({ hasText: '保存しました' }).waitFor();
  await page.reload();
  await items.nth(1).waitFor();
  assert.equal(await items.nth(1).inputValue(), md);
  await page.locator('#items summary').nth(1).click();
  await page.locator('#items strong').filter({ hasText: '確認' }).waitFor();
});

test('無効なタスク指定では別対象の選択・履歴保存を拒否し、明示的に選び直せる', async (t) => {
  const { page, c, url } = await fixture(t);
  updateProjects(c, (db) => {
    const project = db.projects[1];
    project.tasks = [
      { id: 'TASK-A', title: '先頭' },
      { id: 'TASK-B', title: '別作業' },
      { id: 'TASK-C', title: '対象なし' },
    ];
    project.records.push({ ...project.tasks[1] });
  });
  await supportSettingsUrl(page, url);
  const el = (id) => page.locator('#' + id);
  const open = async (query) => {
    const href = url.origin + '/inspection' + query + url.hash;
    const response = query ? await page.goto(href) : await page.reload();
    assert.equal(response.status(), 200);
    assert.equal(page.url(), href);
    await el('workspace').waitFor();
  };
  const history = () => readProjects(c).projects[1].inspections;
  await open('');
  assert.equal(await el('target').inputValue(), 'TASK-A');
  assert.ok(await el('start').isEnabled());
  await open('?taskId=TASK-B&purpose=implementation');
  assert.equal(await el('target').inputValue(), 'TASK-B');
  await el('start').click();
  await page.locator('#history summary').waitFor();
  const before = history();
  assert.deepEqual(
    before.map((run) => run.targetId),
    ['TASK-B'],
  );
  const posts = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/inspection')
      posts.push(req.postDataJSON());
  });
  for (const id of ['', 'TASK-C', 'TASK-A&taskId=TASK-B', 'UNKNOWN']) {
    await open('?taskId=' + id + '&purpose=implementation');
    assert.match(await el('message').innerText(), /選び直して/);
    assert.equal(await el('target').inputValue(), '');
    assert.ok(await el('start').isDisabled());
    assert.ok(await page.locator('#history form button').isDisabled());
    assert.ok(await page.locator('#editor .primary').isDisabled());
    // disabled を迂回して既存の対象 ID を渡しても送信処理が拒否する。
    await el('start').evaluate((button) => {
      button.ownerDocument.getElementById('target').value = 'TASK-A';
      button.onclick();
    });
  }
  assert.deepEqual(posts, []);
  assert.deepEqual(history(), before);
  await el('task').selectOption('TASK-B');
  assert.equal(await el('target').inputValue(), 'TASK-B');
  assert.ok(await el('start').isEnabled());
  await el('start').click();
  await page.locator('#history summary').nth(1).waitFor();
  assert.deepEqual(
    posts.map((body) => body.targetId),
    ['TASK-B'],
  );
  assert.deepEqual(
    history().map((run) => run.targetId),
    ['TASK-B', 'TASK-B'],
  );
});

test(
  '16 MiBちょうどで作成し同長変更の発行ID分を許可して超過時に下書きを保持する',
  {
    skip:
      !existsSync(new URL('../../app/server/request-size.mjs', import.meta.url)) &&
      '共通受信上限の導入後に実行',
  },
  async (t) => {
    const { page, c } = await fixture(t);
    page.setDefaultTimeout(90000);
    const projectId = readProjects(c).projects[1].id;
    const title = '上限の表';
    const base = Buffer.byteLength(
      JSON.stringify({
        action: 'create',
        purpose: 'implementation',
        title,
        items: [{ text: '旧\n' }],
        projectId,
      }),
    );
    const n = 16777216 - base;
    await page.locator('#table').selectOption('');
    await page.locator('#title').fill(title);
    const area = page.locator('#items textarea');
    const message = page.locator('#message');
    let posts = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/api/inspection')) posts++;
    });
    const send = async (prefix, extra) => {
      await area.evaluate(
        (a, { prefix, n, extra }) => {
          a.value = prefix + '\n' + '検'.repeat(Math.floor(n / 3)) + 'x'.repeat((n % 3) + extra);
          a.form.requestSubmit();
        },
        { prefix, n, extra },
      );
      await message.filter({ hasText: /保存しました|上限/ }).waitFor();
      assert.ok(
        await area.evaluate(
          (a, { prefix, n, extra }) =>
            a.value ===
            prefix + '\n' + '検'.repeat(Math.floor(n / 3)) + 'x'.repeat((n % 3) + extra),
          { prefix, n, extra },
        ),
      );
    };
    await send('旧', 1);
    assert.equal(posts, 0);
    await send('旧', 0);
    assert.equal(posts, 1);
    assert.match(await message.innerText(), /保存しました/);
    await send('新', 1);
    assert.equal(posts, 1);
    assert.match(await message.innerText(), /16777330.*16777331.*下書き/);
    assert.ok(readProjects(c).projects[1].checklists.at(-1).items[0].text.startsWith('旧'));
    await send('新', 0);
    assert.equal(posts, 2);
    assert.match(await message.innerText(), /保存しました/);
    const id = await page.locator('#table').inputValue();
    await page.reload();
    await page.locator('#table').selectOption(id);
    assert.ok(
      await area.evaluate(
        (a, n) => a.value === '新\n' + '検'.repeat(Math.floor(n / 3)) + 'x'.repeat(n % 3),
        n,
      ),
    );
  },
);
