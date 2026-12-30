import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { fixture, reply } from '../helpers/ai-provider.mjs';
import { git } from '../helpers/review.mjs';
import { attachSpec } from '../helpers/chat-candidates.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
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
    project.tasks[0].description = '保存画面を調べる';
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
    return reply({ answer: '変更案 <img> diff --git a/name.js b/name.js' });
  });
  let url;
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) url = new URL(line.slice(11));
  });
  const srv = server(c, 0);
  t.after(() => srv.close());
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
  await $('preview').click();
  await $('payload').waitFor();
  const payload = JSON.parse(await $('payload').innerText());
  assert.match(payload.messages[0].content, /保存画面を調べる/);
  assert.match(payload.messages[0].content, /見出しを短くする/);
  assert.ok(payload.messages[0].content.includes(question));
  assert.doesNotMatch(payload.messages[0].content, /name.js|原本|synthetic-only/);
  assert.match(await $('references').innerText(), /送信ファイル\s+なし/);
  assert.match(await $('destination').innerText(), /anthropic/);
  assert.equal(calls.length, 0);
  await $('send').click();
  await $('history')
    .getByText(/変更案 <img>/)
    .waitFor();
  assert.equal(await $('history').locator('img,button').count(), 0);
  assert.deepEqual(calls, [payload]);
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
  assert.equal(calls.length, 1);
  await $('tracked').getByText('client/', { exact: true }).click();
  await $('tracked').locator('input[value="client/name.js"]').check();
  await $('files').fill('name.js');
  assert.equal(await boxes.count(), 2);
  await boxes.last().check();
  assert.match(await $('selected-files').innerText(), /選択 2/);
  await $('preview').click();
  await $('payload').waitFor();
  for (const path of paths) assert.ok((await $('payload').innerText()).includes(path + ' content'));
  await boxes.first().uncheck();
  assert.ok(await $('confirmation').isHidden());
  assert.equal(calls.length, 1);
  await $('preview').click();
  await $('payload').waitFor();
  await $('implement').click();
  assert.ok(await $('confirmation').isHidden());
  assert.ok(await $('preview').isDisabled());
  assert.match(await $('missing').innerText(), /影響分析/);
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
  assert.match(await $('selected-files').innerText(), /server\/name.js/);
  assert.doesNotMatch(await $('selected-files').innerText(), /client\/name.js/);
  assert.equal(calls.length, 1);
  assert.deepEqual(errors, []);
});
