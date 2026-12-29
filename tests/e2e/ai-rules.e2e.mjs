import { setupAiNavigation } from '../helpers/ai-navigation.mjs';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { setup, launch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

test('AI指示を狭幅で編集・確認・記録し、タスクやプロジェクト間で混在させない', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const { url, request } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  const standalone = await setupAiNavigation(page);
  page.setDefaultTimeout(7000);
  const $ = (id) => page.locator('#' + id);
  const leaks = [];
  page.on('request', (req) => {
    const target = new URL(req.url());
    if (
      target.origin !== url.origin ||
      target.search.includes(url.hash.slice(1)) ||
      req.postData()?.includes(url.hash.slice(1))
    )
      leaks.push(req.method());
  });
  await page.goto(url.origin + '/ai-rules.html' + url.hash);
  await $('projects').waitFor();
  assert.equal(await $('workspace').isVisible(), false);
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-A';
    db.projects.push(
      {
        id: 'PROJECT-A',
        directory: repo,
        name: '作業先',
        records: ['a', 'b'].map((id) => ({ id: 'TASK-' + id, title: id, specIds: [] })),
        links: [],
      },
      { id: 'PROJECT-B', directory: aux, name: '別の作業先', records: [], links: [] },
    );
  });
  await page.reload();
  await $('missing').waitFor();
  for (const kind of ['RULE', 'TEMPLATE']) {
    await $('kind').selectOption(kind);
    await $('title').fill(kind);
    await $('text').fill('本文');
    await $('save').press('Enter');
    await $('status')
      .getByText(/保存しました/)
      .waitFor();
    await $('item').selectOption({ index: 1 });
    assert.equal(await $('text').inputValue(), '本文');
    await $('text').fill(kind + ' 更新後');
    await $('save').click();
    await $('status')
      .getByText(/保存しました/)
      .waitFor();
  }
  await $('ai').selectOption('Claude');
  await $('request').fill('確認する');
  await $('allowed').fill('src/');
  await $('denied').fill('src/private/');
  await $('generate').click();
  await $('feedback')
    .getByText(/規約を選択/)
    .waitFor();
  await page.keyboard.press('Space');
  await $('generate').press('Enter');
  await $('feedback')
    .getByText(/Claude/)
    .waitFor();
  const preview = await $('preview').inputValue();
  assert.match(preview, /TEMPLATE 更新後[\s\S]*RULE 更新後[\s\S]*src\/private/);
  await $('copy').press('Enter');
  await $('notice')
    .getByText(/コピー/)
    .waitFor();
  await $('record').press('Enter');
  await $('notice')
    .getByText(/記録しました/)
    .waitFor();
  await page.locator('#history summary').press('Enter');
  assert.equal(await page.locator('#history textarea').inputValue(), preview);
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  await $('task').selectOption('TASK-b');
  await $('history')
    .getByText(/記録はありません/)
    .waitFor();
  assert.equal(await $('request').inputValue(), '');
  for (const kind of ['RULE', 'TEMPLATE']) {
    await $('kind').selectOption(kind);
    await $('item').selectOption({ index: 1 });
    page.once('dialog', (dialog) => dialog.accept());
    await $('remove').click();
    await $('status')
      .getByText(/削除しました/)
      .waitFor();
  }
  await $('task').selectOption('TASK-a');
  await page.locator('#history summary').click();
  assert.equal(await page.locator('#history textarea').inputValue(), preview);
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-B';
  });
  await $('title').fill('別の対象には保存しない');
  await $('text').fill('本文');
  await $('save').click();
  if (standalone) {
    await $('state')
      .getByText(/作業対象が変わりました/)
      .waitFor();
    assert.equal(await $('workspace').isVisible(), false);
    await page.reload();
  }
  await $('project').getByText('別の作業先').waitFor();
  if (!standalone) assert.equal(await $('app-project').inputValue(), 'PROJECT-B');
  const active = await (await request('/api/ai-rules')).json();
  assert.equal(active.projectId, 'PROJECT-B');
  assert.deepEqual(active.templates, []);
  assert.deepEqual(active.rules, []);
  assert.equal(await $('title').inputValue(), '');
  assert.deepEqual(leaks, []);
});

test('別タブのプロジェクト切替とコピー直前の通信失敗で旧指示を渡さない', async (t) => {
  const { repo, aux } = setup(t);
  updateProjects(context(repo), (db) => {
    db.activeProjectId = 'PROJECT-A';
    db.projects.push(
      {
        id: 'PROJECT-A',
        name: '対象A',
        directory: repo,
        links: [],
        records: [
          { id: 'TASK-a', title: '作業', specIds: [] },
          { id: 'RULE-a', title: '規約', specIds: [] },
          { id: 'TEMPLATE-a', title: '雛形', specIds: [] },
        ],
        aiRules: {
          rules: [{ id: 'RULE-a', title: '規約', text: '規約本文' }],
          templates: [{ id: 'TEMPLATE-a', title: '雛形', text: '雛形本文' }],
          instructions: [],
        },
      },
      { id: 'PROJECT-B', name: '対象B', directory: aux, records: [], links: [] },
    );
  });
  const { url } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const ctx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  ctx.setDefaultTimeout(7000);
  const other = await ctx.newPage();

  await other.goto(url.origin + '/projects' + url.hash);
  const page = await ctx.newPage();

  const standalone = await setupAiNavigation(page);
  const $ = (id) => page.locator('#' + id);
  async function prepare() {
    await page.goto(url.origin + '/ai-rules.html' + url.hash);
    await page.locator('#rules input').check();
    await $('request').fill('Aだけの指示');
    await $('allowed').fill('src/');
    await $('generate').click();
    await $('feedback').getByText(/Codex/).waitFor();
  }
  await prepare();
  await $('copy').click();
  await $('notice').getByText('全文をコピーしました。').waitFor();
  assert.equal(
    (await page.evaluate(() => globalThis.navigator.clipboard.readText())).replaceAll('\r\n', '\n'),
    await $('preview').inputValue(),
  );
  await page.evaluate(() => globalThis.navigator.clipboard.writeText('変更前'));
  const resume = () => page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
  await resume();
  await $('notice')
    .getByText(/再確認しました/)
    .waitFor();
  assert.equal(await page.evaluate(() => globalThis.navigator.clipboard.readText()), '変更前');
  // 記録後、履歴GETに続く照合だけを止めて同じ対象へ復帰する。
  const release = Promise.withResolvers();
  const held = Promise.withResolvers();
  let records = 0;
  page.on('request', (req) => {
    if (
      req.method() === 'POST' &&
      req.url().endsWith('/api/ai-rules/instructions') &&
      req.postDataJSON().action === 'record'
    )
      records++;
  });
  await page.route(
    '**/api/ai-rules/instructions?taskId=*',
    async (route) => {
      await page.route(
        '**/api/projects',
        async (check) => {
          const response = await check.fetch();
          held.resolve();
          await release.promise;
          await check.fulfill({ response });
        },
        { times: 1 },
      );
      await route.continue();
    },
    { times: 1 },
  );
  await $('record').click();
  await $('notice')
    .getByText(/記録しました/)
    .waitFor();
  await held.promise;
  await other.bringToFront();
  await page.bringToFront();
  await resume();
  await page.waitForFunction(() => !globalThis.document.getElementById('workspace').inert);
  release.resolve();
  await page.locator('#history summary').waitFor();
  await page.waitForLoadState('networkidle');
  assert.equal(records, 1);
  assert.equal(await page.locator('#history summary').count(), 1);
  assert.match(await page.locator('#history textarea').inputValue(), /Aだけの指示/);
  assert.match(await $('notice').textContent(), /記録しました/);
  await $('generate').click();
  await $('feedback').getByText(/Codex/).waitFor();
  await $('copy').click();
  await $('notice').getByText('全文をコピーしました。').waitFor();
  updateProjects(context(repo), (db) => {
    db.projects[0].aiRules.rules[0].text = '変更された規約';
  });
  await resume();
  await $('notice')
    .getByText(/内容が変わりました/)
    .waitFor();
  assert.ok(await $('record').isDisabled());
  assert.equal(await $('preview').inputValue(), '');
  await $('generate').click();
  await $('feedback').getByText(/Codex/).waitFor();
  await page.evaluate(() => globalThis.navigator.clipboard.writeText('変更前'));
  await page.route('**/api/projects', (route) => route.abort(), { times: 1 });
  await $('copy').click();
  await $('state')
    .getByText(/確認できません/)
    .waitFor();
  assert.equal(await $('preview').inputValue(), '');
  assert.equal(await page.evaluate(() => globalThis.navigator.clipboard.readText()), '変更前');
  await page.goto('about:blank');
  await prepare();
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  await page.route(
    '**/api/projects',
    async (route) => {
      const response = await route.fetch();
      started.resolve();
      await gate.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await $('copy').click();
  await started.promise;
  assert.ok(await $('copy').isDisabled());
  assert.equal(await $('preview').inputValue(), '');
  await other.bringToFront();
  await other.locator('#list').getByRole('button', { name: '対象B' }).click();
  await other
    .locator('#message')
    .getByText(/切り替えました/)
    .waitFor();
  if (standalone) {
    await page.bringToFront();
    await resume();
    await $('state')
      .getByText(/作業対象が変わりました/)
      .waitFor();
  } else {
    // 実ナビは別タブの通知だけで作業対象を再取得する。
    await $('project').getByText('対象B').waitFor();
    await other.locator('#list').getByRole('button', { name: '対象A' }).click();
    await $('project').getByText('対象A').waitFor();
    await page.bringToFront();
  }
  gate.resolve();
  await page.waitForLoadState('networkidle');
  assert.ok(await $('copy').isDisabled());
  assert.equal(await $('preview').inputValue(), '');
  assert.equal(await page.evaluate(() => globalThis.navigator.clipboard.readText()), '変更前');
});

const shared = existsSync(new URL('../../front/shared/attachments.js', import.meta.url));

test('案件既定から明示解除を保存し、案件継承へ戻す。添付の取込は下書きに限定', async (t) => {
  const { repo } = setup(t);
  const c = context(repo);
  const { url } = await launch(t, repo);
  const projectId = 'PROJECT-A',
    taskId = 'TASK-a';
  const task = { id: taskId, title: 'タスク', specIds: [] };
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
    db.projects.push({
      id: projectId,
      name: '対象A',
      directory: repo,
      records: [
        task,
        { id: 'RULE-a', title: '規約A', specIds: [] },
        { id: 'RULE-b', title: '規約B', specIds: [] },
        { id: 'TEMPLATE-a', title: '雛形', specIds: [] },
      ],
      links: [],
      tasks: [{ ...task, dependsOn: [] }],
      defaults: { ruleIds: ['RULE-a'] },
      aiRules: {
        rules: [
          { id: 'RULE-a', title: '規約A', text: '元の規約' },
          { id: 'RULE-b', title: '規約B', text: '別の規約' },
        ],
        templates: [{ id: 'TEMPLATE-a', title: '雛形', text: '最小限' }],
        instructions: [],
      },
    });
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(15000);
  const $ = (id) => page.locator('#' + id);
  const posts = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && !req.url().includes('/api/attachments?')) posts.push(req.url());
  });
  await page.goto(url.origin + '/ai-rules.html' + url.hash);
  const first = page.locator('#rules input').first();
  await first.uncheck();
  await $('storeRules').click();
  await $('reason')
    .getByText(/タスクの初期値/)
    .waitFor();
  await page.reload();
  await $('reason')
    .getByText(/タスクの初期値/)
    .waitFor();
  assert.ok(!(await first.isChecked()));
  await $('inheritRules').click();
  await $('reason')
    .getByText(/案件の初期値/)
    .waitFor();
  assert.ok(await first.isChecked());
  const second = await page.context().newPage();
  await second.goto(url.origin + '/ai-rules.html' + url.hash);
  await second.locator('#rules input').first().uncheck();
  await second.locator('#storeRules').click();
  await second
    .locator('#reason')
    .getByText(/タスクの初期値/)
    .waitFor();
  await page.bringToFront();
  await page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
  await $('reason')
    .getByText(/タスクの初期値。適用なし/)
    .waitFor();
  assert.ok(!(await first.isChecked()));
  await $('allowed').fill('src/');
  await $('request').fill('確認');
  await $('generate').click();
  await $('feedback')
    .getByText(/規約を選択/)
    .waitFor();
  assert.equal(await $('preview').inputValue(), '');
  await first.check();
  await $('request').fill('あ'.repeat(shared ? 1800 : 10));
  await $('generate').click();
  await $('feedback')
    .getByText(/作成しました/)
    .waitFor();
  const instruction = await $('preview').inputValue();
  assert.match(instruction, /元の規約/);
  await $('record').click();
  await $('history').locator('summary').waitFor();
  assert.equal(await $('history').locator('textarea').inputValue(), instruction);
  posts.length = 0;
  await $('item').selectOption('RULE-a');
  const md = '# 範囲\n<img src=x onerror=alert(1)>';
  await $('render').locator('summary').click();
  const panel = $('attachments');
  if (!shared) {
    await panel.getByText(/共通添付を利用できません/).waitFor();
    await $('text').fill(md);
    assert.match(await $('markdown').textContent(), /<img/);
    assert.equal(await $('markdown').locator('img').count(), 0);
    assert.deepEqual(posts, []);
    return;
  }
  const button = (name) => panel.getByRole('button', { name, exact: true });
  async function upload(name, buffer) {
    await panel
      .locator('input')
      .setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
    await button('原本を添付').click();
  }
  await upload('invalid.md', Buffer.from([255]));
  await panel.getByText(/Markdown/).waitFor();
  await upload('test.md', Buffer.from(md));
  await button('プレビュー').click();
  await panel.locator('h2').waitFor();
  assert.equal(await panel.locator('img').count(), 0);
  const dialogs = [];
  async function apply(accept) {
    page.once('dialog', async (dialog) => {
      dialogs.push(dialog.message());
      if (accept) await dialog.accept();
      else await dialog.dismiss();
    });
    await button('下書きに取り込む').click();
  }
  await apply(false);
  assert.equal(await $('text').inputValue(), '元の規約');
  await apply(true);
  await $('markdown').locator('h2').waitFor();
  assert.match(dialogs[0], /下書き/);
  assert.equal(await $('markdown').locator('img').count(), 0);
  assert.equal(await $('text').inputValue(), '元の規約\n\n' + md);
  const { ZipFile } = await import('yazl');
  const zip = new ZipFile();
  const add = (name, xml) => zip.addBuffer(Buffer.from(xml), name);
  add(
    'xl/workbook.xml',
    '<workbook><sheets><sheet name="A" r:id="a"/><sheet name="B" r:id="b"/></sheets></workbook>',
  );
  add(
    'xl/_rels/workbook.xml.rels',
    '<Relationships><Relationship Id="a" Type="x/worksheet" Target="worksheets/a.xml"/><Relationship Id="b" Type="x/worksheet" Target="worksheets/b.xml"/></Relationships>',
  );
  for (const id of ['a', 'b'])
    add(
      'xl/worksheets/' + id + '.xml',
      '<worksheet><sheetData><row><c t="inlineStr"><is><t>' +
        id +
        '</t></is></c><c><v>3</v></c></row></sheetData></worksheet>',
    );
  zip.end();
  const chunks = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk);
  // 返却順に依存しないよう、旧不具合の再現順に固定する。
  const listPattern = '**/api/attachments?*';
  const xlsxFirst = async (route) => {
    const response = await route.fetch();
    if (route.request().method() === 'GET') {
      const rows = await response.json();
      if (Array.isArray(rows))
        return route.fulfill({ response, json: rows.sort((a, b) => b.name.localeCompare(a.name)) });
    }
    await route.fulfill({ response });
  };
  await page.route(listPattern, xlsxFirst);
  await upload('test.xlsx', Buffer.concat(chunks));
  await panel.getByText(/^test\.xlsx（/).waitFor();
  await page.unroute(listPattern, xlsxFirst);
  // 子孫全体の先頭テキストで親の一覧まで拾うと、添付順次第で別の行を開く。
  await panel
    .getByText(/^test\.xlsx（/)
    .getByRole('button', { name: 'プレビュー' })
    .click();
  await panel.locator('select').selectOption('B');
  await apply(true);
  await panel.getByText(/下書きに反映/).waitFor();
  assert.equal(await $('text').inputValue(), '元の規約\n\n' + md + '\n\nb\t3');
  assert.deepEqual(posts, []);
  assert.equal(readProjects(c).projects[0].aiRules.rules[0].text, '元の規約');
  // 取込確認後の再照合が返る前に編集対象を切り替える。
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route(
    '**/api/attachments?*',
    async (route) => {
      const response = await route.fetch();
      held.resolve();
      await release.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await apply(true);
  await held.promise;
  await $('item').selectOption('RULE-b');
  release.resolve();
  await page.waitForLoadState('networkidle');
  assert.equal(await $('text').inputValue(), '別の規約');
  assert.doesNotMatch(await panel.textContent(), /test.md|test.xlsx/);
});

test(
  '規約と雛形の上限ちょうどの作成、同長更新、1バイト超過で本文維持',
  { skip: !shared },
  async (t) => {
    const { repo } = setup(t);
    const { url, request } = await launch(t, repo);
    const { activeProjectId: projectId } = await (
      await request('/api/projects', {
        method: 'POST',
        headers: { Origin: url.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', name: '長文', directory: repo }),
      })
    ).json();
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const $ = (id) => page.locator('#' + id);
    await page.goto(url.origin + '/ai-rules.html' + url.hash);
    for (const kind of ['RULE', 'TEMPLATE']) {
      await $('kind').selectOption(kind);
      await $('title').fill(kind);
      const bytes =
        1048576 -
        Buffer.byteLength(
          JSON.stringify({ action: 'create', kind, projectId, title: kind, text: '' }),
        );
      const original = '文'.repeat(Math.floor(bytes / 3)) + '.'.repeat(bytes % 3);
      const updated = original.replace('文', '改');
      async function save(text, expected) {
        await $('text').fill(text);
        const sent = page.waitForResponse(
          (r) => r.url().endsWith('/api/ai-rules') && r.request().method() === 'POST',
        );
        await $('save').click();
        assert.equal((await sent).status(), expected);
        await $('status')
          .getByText(expected === 200 ? /変更を保存/ : /上限/)
          .waitFor();
      }
      await save(original, 200);
      await $('item').selectOption({ index: 1 });
      assert.ok((await $('text').inputValue()) === original);
      await save(updated, 200);
      await $('item').selectOption({ index: 1 });
      await save(updated + 'x', 413);
      await page.reload();
      await $('kind').selectOption(kind);
      await $('item').selectOption({ index: 1 });
      assert.ok((await $('text').inputValue()) === updated);
    }
  },
);
