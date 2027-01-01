import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { envelope, fixture, thinking } from '../helpers/ai-provider.mjs';
import { git, setup } from '../helpers/review.mjs';
import { attachSpec } from '../helpers/chat-candidates.mjs';
import { openRegistry, readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { setImmediate as settle } from 'node:timers/promises';
import { mockCodex } from '../helpers/codex.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { handle as rules } from '../../app/server/ai-rules.mjs';
import { handle as aiSettings } from '../../app/server/ai-settings.mjs';
import { handle as projects } from '../../app/server/projects.mjs';
import { handle as implementation } from '../../app/server/implementation.mjs';
import { server } from '../../app/server/web.mjs';

test('相談の確認と実装切替、追跡ファイル検索・選択・分析往復を実HTTPで確認する', async (t) => {
  const { c } = fixture(t);
  const paths = ['client/name.js', 'server/name.js'];
  for (const path of paths) {
    mkdirSync(join(c.root, path.split('/')[0]));
    writeFileSync(join(c.root, path), path + ' content');
    git(c.root, 'add', path);
  }
  const batch = Array.from({ length: 26 }, (_, i) => 'sample-' + i + '.txt');
  for (const path of batch) writeFileSync(join(c.root, path), 'sample');
  git(c.root, 'add', '--', ...batch);
  updateProjects(c, (db) => {
    const project = db.projects[0];
    delete project.impacts;
    attachSpec(project);
    project.plans = [{id:'PLAN-next',title:'計画',steps:[]}];
    Object.assign(project.tasks[0], {planId:'PLAN-next',status:'pending'});
    project.tasks[0].description = '保存画面を調べる';
    const other = {
      ...project.tasks[0],
      id: 'TASK-b',
      title: '検索',
      description: '検索条件を確認',
    };
    project.tasks.push(other);
    project.records.push(other);
  });
  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-only';
  t.after(() => {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    calls.push(JSON.parse(options.body));
    const text = '変更案 <img> 認証とトークンの error 処理 diff --git a/name.js b/name.js';
    return envelope([thinking, { type: 'text', text }]);
  });
  let url;
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) url = new URL(line.slice(11));
  });
  const srv = server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (r) =>
    new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort(),
  );
  const $ = (id) => page.locator('#' + id);
  await page.goto(url.origin + '/implementation-chat' + url.hash);
  const question = 'いま設定されているタスク読めている？';
  await $('request').fill(question);
  await $('ai').selectOption('Claude');
  const before = readProjects(c);
  assert.match(await $('draft').locator(':scope > small').innerText(), /利用料金/);
  const summary = $('extras').locator('summary').first();
  const source = (id) => $('sources').locator('input[value="' + id + '"]');
  const submit = async (expected) => {
    const index = calls.length;
    const answers = $('history').getByText(/変更案 <img>/);
    const previous = await answers.count();
    await $('preview').click();
    await answers.nth(previous).waitFor();
    assert.equal(calls.length, index + 1);
    assert.equal(calls[index].messages[0].content, expected);
    assert.equal(await $('extras').locator('input:checked').count(), 0);
    assert.match(await summary.textContent(), /0件質問のみ/);
  };
  await summary.filter({ hasText: '保存画面を調べる' }).waitFor();
  assert.match(await summary.textContent(), /1件タスク「編集」/);
  assert.equal(await $('extras').locator('input:checked').count(), 1);
  assert.ok(await source('TASK-a').isChecked());
  await submit(question + '\n\nタスク　編集\n保存画面を調べる');
  await $('reload').click();
  await $('workspace').waitFor();
  assert.match(await summary.textContent(), /0件質問のみ/);
  await summary.focus();
  await page.keyboard.press('Enter');
  assert.ok(await source('TASK-a').isHidden());
  // 送信内容の見出し、タスクの見出し、候補欄、追加の順に進む。
  // 空の項目のままでは「追加」を押せないため、キーで候補を選んでから進む。
  for (const key of ['Tab', 'Tab', 'ArrowDown', 'Tab']) await page.keyboard.press(key);
  await page.keyboard.press('Space');
  assert.ok(await source('TASK-a').isChecked());
  assert.ok(await source('TASK-a').isVisible());
  await source('TASK-a').uncheck();
  await summary.press('Space');
  assert.ok(await $('sources').isHidden());
  // フォーカス復帰で案件IDが一時的に空になる。再照合中に送信できないことも確認する。
  const pending = Promise.withResolvers();
  await page.route(
    '**/api/projects',
    async (route) => {
      await pending.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
  try {
    await page.locator('#app-nav[data-project-state=loading]').waitFor();
    assert.ok(await $('workspace').isVisible());
    assert.ok(await $('preview').isDisabled());
  } finally {
    pending.resolve();
  }
  await page.locator('#preview:enabled').waitFor();
  assert.equal(await $('task').inputValue(), 'TASK-a');
  assert.equal(await $('request').inputValue(), question);
  assert.equal(
    await $('history')
      .getByText(/変更案 <img>/)
      .count(),
    1,
  );
  assert.match(await summary.textContent(), /0件質問のみ/);
  assert.ok(!(await source('TASK-a').isChecked()));
  await submit(question);
  await summary.click();
  await $('task-choice').selectOption('TASK-a');
  await $('add-task').click();
  const suggestion = source('suggest_next_task:TASK-a');
  assert.equal(await suggestion.isChecked(), false);
  await suggestion.check();
  await source('SPEC-a').check();
  await $('materials').filter({ hasText: '見出しを短くする' }).waitFor();
  assert.match(await $('materials').textContent(), /保存画面を調べる/);
  const sentMaterials = await $('materials').textContent();
  assert.match(sentMaterials, /次の作業\s編集\n未着手・先行タスクなし/);
  assert.equal(calls.length, 2);
  await submit(question + '\n\n' + sentMaterials);
  assert.equal(await $('history').locator('img,button').count(), 0);
  assert.equal(calls.length, 3);
  assert.equal(await $('extras').locator('input:checked').count(), 0);
  assert.doesNotMatch(JSON.stringify(calls), /name.js|原本|synthetic-only/);
  assert.deepEqual(readProjects(c), before);
  const post = (path, data, authorized = true) =>
    page.request.post(url.origin + path, {
      headers: {
        Origin: url.origin,
        ...(authorized ? { Authorization: 'Bearer ' + url.hash.slice(1) } : {}),
      },
      data,
    });
  const forged = { projectId: 'PROJECT-a', taskId: 'TASK-a', resultId: 'consult', approved: true };
  assert.equal((await post('/api/ai-rules/instructions?consult', {}, false)).status(), 403);
  for (const path of ['propose', 'apply'])
    assert.equal((await post('/api/implementation/' + path, forged)).status(), 409);
  assert.deepEqual(readProjects(c), before);
  const boxes = $('tracked').locator('input');
  const draft = {
    projectId: 'PROJECT-a',
    taskId: 'TASK-a',
    ai: 'Claude',
    request: question,
    action: 'preview',
  };
  for (const count of [0, 1, 25, 26]) {
    const targetPaths = batch.slice(0, count);
    const response = await post('/api/ai-rules/instructions?consult', { ...draft, targetPaths });
    assert.equal(response.status(), count > 25 ? 409 : 200);
    if (!count || count > 25) {
      const refused = await post('/api/implementation/impact', {
        projectId: draft.projectId,
        taskId: draft.taskId,
        targets: targetPaths.map((file) => ({ file })),
      });
      assert.equal(refused.status(), 409);
    }
  }
  assert.equal(calls.length, 3);
  await $('tracked').getByText('client/', { exact: true }).click();
  await $('tracked').locator('input[value="client/name.js"]').check();
  await $('files').fill('name.js');
  assert.equal(await boxes.count(), 2);
  await boxes.last().check();
  assert.match(await $('selected-files').innerText(), /選択 2/);
  await $('materials').filter({ hasText: 'server/name.js content' }).waitFor();
  for (const path of paths)
    assert.ok((await $('materials').innerText()).includes(path + ' content'));
  const removeClient = $('selected-files').getByRole('button', { name: '解除 client/name.js', exact: true });
  assert.equal(await removeClient.innerText(), '解除');
  await removeClient.press('Enter');
  assert.equal(await boxes.first().isChecked(), false);
  assert.equal(await boxes.last().isChecked(), true);
  assert.ok(await $('confirmation').isHidden());
  assert.equal(calls.length, 3);
  await $('implement').click();
  assert.ok(await $('confirmation').isHidden());
  assert.ok(await $('preview').isDisabled());
  assert.match(await $('missing').innerText(), /規約を選択/);
  assert.match(await $('target-scope').innerText(), /すべてのファイルが対象/);
  assert.match(await $('history').innerText(), /変更案 <img>/);
  const routed = await page.locator('[data-panel="impact"]').count();
  const step = (key) => page.locator('.screen-links a[data-screen="' + key + '"]').click();
  if (routed) await step('impact');
  assert.ok(await $('analyze').isDisabled());
  await $('files').fill('sample-');
  for (let i = 0; i < 25; i++) {
    await boxes.nth(i).check();
    if (!i) assert.ok(await $('analyze').isEnabled());
  }
  assert.ok(await boxes.last().isDisabled());
  assert.match(await $('selected-files').innerText(), /選択 25/);
  await $('analyze').click();
  await $('status')
    .getByText(/分析しました/)
    .waitFor();
  assert.equal(readProjects(c).projects[0].impacts['TASK-a'].direct.length, 25);
  for (let i = 0; i < 25; i++) await boxes.nth(i).uncheck();
  assert.ok(await $('analyze').isDisabled());
  await $('files').fill('name.js');
  await boxes.first().check();
  await boxes.last().check();
  await $('analyze').click();
  await $('status')
    .getByText(/分析しました/)
    .waitFor();
  if (routed) await step('chat');
  assert.equal(await $('request').inputValue(), question);
  await $('rules').locator('input').check();
  assert.ok(await $('preview').isDisabled());
  assert.match(await $('missing').innerText(), /送信ファイルの選択/);
  await $('targets').locator('input').first().check();
  if (routed) await step('impact');
  assert.equal(await $('tracked').locator('input:checked').count(), 2);
  if (routed) await step('chat');
  assert.equal(await $('targets').locator('input:checked').count(), 1);
  assert.equal(await $('request').inputValue(), question);
  assert.ok(await $('preview').isEnabled());
  if (routed) await step('impact');
  await boxes.last().uncheck();
  if (routed) await step('chat');
  assert.ok(await $('preview').isDisabled());
  await $('consult').click();
  assert.match(await $('selected-files').textContent(), /選択 0/);
  assert.doesNotMatch(await $('selected-files').innerText(), /client\/name.js/);
  assert.equal(calls.length, 3);
  page.once('dialog', (dialog) => dialog.accept());
  await $('task').selectOption('TASK-b');
  await summary.filter({ hasText: '検索条件を確認' }).waitFor();
  assert.equal(await $('request').inputValue(), '');
  assert.ok(await source('TASK-b').isChecked());
  assert.ok(!(await source('TASK-a').isChecked()));
  await $('request').fill('別の質問');
  await submit('別の質問\n\nタスク　検索\n検索条件を確認');
  const gate = source('check_phase_gate:PROJECT-a');
  assert.equal(await gate.isChecked(), false);
  if (!(await $('sources').isVisible())) await summary.click();
  await gate.check();
  await $('request').fill('工程は？');
  await summary.filter({ hasText: '完了チェック' }).waitFor();
  const gateIndex = calls.length;
  const priorAnswers = await $('history').getByText(/変更案 <img>/).count();
  await $('preview').click();
  await $('history').getByText(/変更案 <img>/).nth(priorAnswers).waitFor();
  const sent = calls[gateIndex].messages[0].content;
  assert.match(sent, /工程は？[\s\S]*完了チェック[\s\S]*テスト\s未確認/);
  assert.doesNotMatch(sent, /TASK-|SPEC-|検索条件を確認/);
  for (const allOff of [false, true]) {
    const config = await (
      await page.request.get(url.origin + '/api/implementation/tools', {
        headers: { Authorization: 'Bearer ' + url.hash.slice(1) },
      })
    ).json();
    const disabled = allOff
      ? [...config.tools, ...config.sourceSwitches].map((t) => t.name)
      : ['get_task'];
    const saved = await post('/api/implementation/tools', {
      disabled,
      projectId: config.projectId,
      selectionRevision: config.selectionRevision,
      revision: config.revision,
      tests: [],
    });
    assert.equal(saved.status(), 200);
    await page.reload();
    await $('ai').selectOption('Claude');
    const text = allOff ? '全オフの質問' : 'タスクなしの質問';
    await $('request').fill(text);
    assert.match(await summary.textContent(), /0件質問のみ/);
    assert.equal(await source('TASK-b').count(), 0);
    assert.equal(await suggestion.count(), 0);
    assert.equal(await source('SPEC-a').count(), allOff ? 0 : 1);
    await submit(text);
    assert.deepEqual(calls.at(-1).system, calls[0].system);
  }
  assert.equal(await $('extras').locator('input[type=checkbox]').count(), 0);
  assert.deepEqual(errors, []);
});

test('模擬Codexの自由回答と検証失敗を一回ずつ受信し、閲覧で再送しない', async (t) => {
  const { project: p } = fixture(t);
  const c = openRegistry(null, setup(t).aux);
  updateProjects(c, (db) => {
    db.projects.push(p);
    db.activeProjectId = p.id;
    const plan = { id: 'PLAN-a', title: '計画', steps: [] };
    p.plans = [plan];
    p.tasks[0].planId = plan.id;
    p.links.push({ fromId: plan.id, toId: 'TASK-a', relation: 'hasTask' });
    const design = { id: 'DESIGN-a', type: 'DESIGN', title: '設計資料', content: '設計本文' };
    attachSpec(p);
    p.documents.push(design);
    p.records.push(plan, design);
    p.aiRules.templates[0].text = 'PDF比較';
    p.impacts['TASK-a'].direct = [{ file: 'note.txt' }];
    p.checklists = [
      { id: 'CHECKLIST-a', purpose: 'implementation', items: [{ id: 'ITEM-a', text: '確認' }] },
    ];
  });
  const options = { raw: 'タスクを読み取れました。' };
  const { client, calls } = mockCodex(options);
  await client.settings('login');
  await settle();
  assert.equal((await client.settings()).state, 'ready');
  const routes = new Map([
    ['projects', projects],
    ['implementation', implementation],
    ['ai-settings', (args) => aiSettings(args, client)],
    ['ai-rules', (args) => rules(args, undefined, undefined, undefined, client)],
  ]);
  let url;
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) url = new URL(line.slice(11));
  });
  const srv = server(c, 0, routes);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', (r) =>
    new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort(),
  );
  const $ = (id) => page.locator('#' + id);
  const count = () => calls.filter((call) => call.method === 'turn/start').length;
  await page.goto(url.origin + '/implementation-chat' + url.hash);
  await $('request').fill('いま設定されているタスク読めている？');
  await $('extras').locator('summary').first().click();
  assert.equal(await $('extras').locator('input:checked').count(), 1);
  await $('sources').locator('[value="DESIGN-a"]').check();
  await $('sources').locator('[value="RULE-a"]').check();
  await $('materials').filter({ hasText: '短くする' }).waitFor();
  assert.match(await $('materials').textContent(), /設計本文/);
  await page.getByRole('button', { name: '全て解除' }).click();
  assert.equal(count(), 0);
  await $('preview').dblclick();
  await $('history').getByText(options.raw).waitFor();
  assert.equal(count(), 1);
  const sent = () => calls.filter((c) => c.method === 'turn/start').at(-1).params.input[0].text;
  assert.doesNotMatch(
    sent(),
    /設計資料|設計本文|編集|仕様|短くする|PDF比較|規約|note.txt|initial|TASK-a|PROJECT-a/,
  );
  assert.ok(sent().endsWith(await $('request').inputValue()));
  const check = async (expected, implementation = false) => {
    const start = count();
    await $('preview').click();
    if (implementation) {
      await $('payload')
        .waitFor({ timeout: 5000 })
        .catch(async () => assert.fail(await $('status').innerText()));
      await $('send').click();
    }
    const disclosure = $('history').getByText('未検証の回答を見る');
    await disclosure.waitFor();
    assert.equal(count(), start + 1);
    await disclosure.click();
    await $('history').locator('pre').filter({ hasText: expected }).waitFor();
    assert.equal(await $('history').locator('img').count(), 0);
    await disclosure.click();
    assert.equal(count(), start + 1);
    assert.equal(await $('approval').textContent(), '');
  };
  options.raw = '{"message":"相談の回答 <img>"}';
  await $('request').fill('別の質問');
  await check('相談の回答');
  await $('implement').click();
  assert.equal(await $('history').getByText('未検証の回答を見る').count(), 0);
  await $('rules').locator('input').check();
  await $('targets').locator('input[value="note.txt"]').check();
  options.raw = '実装の回答だけです。<img>';
  await check('実装の回答', true);
  assert.equal(count(), 3);
  const saved = readProjects(c).projects[0].aiResults[0];
  assert.equal(saved.status, 'invalid');
  assert.equal(saved.failure, 'format');
  assert.doesNotMatch(JSON.stringify(saved), /実装の回答だけ/);
  await $('consult').click();
  assert.equal(await $('history').getByText('未検証の回答を見る').count(), 0);
  assert.equal(await $('payload').textContent(), '');
  assert.equal(count(), 3);
  // 応答受信直後、相談の再照合に入る前に別案件へ切り替える。
  options.raw = '旧案件だけの回答';
  const send = client.send;
  client.send = async (...args) => {
    const result = await send(...args);
    updateProjects(c, (db) => {
      db.projects.push({
        id: 'PROJECT-b',
        name: '別案件',
        directory: c.dir,
        links: [],
        records: [],
      });
      db.activeProjectId = 'PROJECT-b';
    });
    return result;
  };
  await $('request').fill('案件切替の質問');
  await $('preview').click();
  await $('status').filter({ hasText: '回答受信済み' }).waitFor();
  assert.match(await $('status').textContent(), /応答後の再照合.*追跡ID/);
  await $('workspace').waitFor({ state: 'hidden' });
  assert.doesNotMatch(await page.locator('body').textContent(), /旧案件だけの回答/);
  assert.equal(count(), 4);
});
