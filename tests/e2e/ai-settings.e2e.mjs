import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { browserTest } from '../helpers/browser-test.mjs';
import { fixture } from '../helpers/ai-provider.mjs';
import { mockCodex } from '../helpers/codex.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { server } from '../../app/server/web.mjs';
import { handle as settings } from '../../app/server/ai-settings.mjs';
import { handle as rules } from '../../app/server/ai-rules.mjs';
import { handle as projects } from '../../app/server/projects.mjs';
import { handle as implementation } from '../../app/server/implementation.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

browserTest('模擬Codexでブラウザー認証、確認送信、履歴参照、ログアウト', async (t) => {
  const { c, file, input } = fixture(t);
  await implementation({
    c,
    method: 'POST',
    url: new URL('http://localhost/api/implementation/impact'),
    body: { projectId: input.projectId, taskId: input.taskId, targets: [{ file: 'note.txt' }] },
  });
  updateProjects(c, (db) => {
    db.projects[0].defaults = { ruleIds: input.ruleIds };
    db.projects[0].checklists = [
      {
        id: 'CHECKLIST-test',
        purpose: 'implementation',
        title: '確認',
        items: [{ id: 'ITEM-test', text: '変更範囲' }],
      },
    ];
  });
  const { client, calls } = mockCodex();
  let url;
  t.mock.method(console, 'log', (line) => {
    url = new URL(line.split('Dashboard: ')[1]);
  });
  const srv = server(
    c,
    0,
    new Map([
      ['projects', projects],
      ['implementation', implementation],
      ['ai-settings', (args) => settings(args, client)],
      ['ai-rules', (args) => rules(args, undefined, undefined, undefined, client)],
    ]),
  );
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  assert.equal((await fetch(url.origin + '/api/ai-settings')).status, 403);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.route('**/*', (route) => {
    const target = new URL(route.request().url());
    if (target.origin === url.origin) return route.continue();
    if (target.origin === 'https://auth.openai.com') return route.fulfill({ body: 'mock' });
    return route.abort();
  });
  const page = await context.newPage();
  const $ = (id) => page.locator('#' + id);
  await page.goto(url.origin + '/ai-settings' + url.hash);
  await $('login').click();
  await $('logout').waitFor();
  await $('instructions').click();
  await $('ai').selectOption('Codex');
  assert.ok(await page.locator('#rules input').isChecked());
  assert.match(await $('reason').innerText(), /案件の初期値/);
  await $('allowed').fill('note.txt');
  await $('request').fill('変更');
  await $('generate').click();
  await page.locator('#targets input').check();
  await $('prepare').click();
  await $('payload').waitFor();
  assert.match(await $('destination').innerText(), /OpenAI Codex/);
  assert.doesNotMatch(await $('payload').inputValue(), /private|excluded/);
  assert.ok(!calls.some((c) => c.method === 'turn/start'));
  const payload = JSON.parse(await $('payload').inputValue());
  await $('deliver').dblclick();
  await page.locator('#history summary').filter({ hasText: /成功/ }).waitFor();
  const [{ ai, resultId, instructionId }] = readProjects(c).projects[0].aiResults;
  assert.equal(ai, 'Codex');
  const [stored] = readProjects(c).projects[0].aiRules.instructions;
  assert.deepEqual(stored.ruleIds, input.ruleIds);
  assert.match(stored.instruction, /短くする/);
  assert.ok(payload.text.includes(stored.instruction + '\n\n対象ファイル\n'));
  assert.equal(
    calls.find((call) => call.method === 'turn/start').params.input[0].text,
    payload.text,
  );
  await $('review').click();
  await $('checklist').selectOption('CHECKLIST-test');
  await $('ai-result').selectOption(resultId);
  const proposed = page.waitForResponse((r) => r.url().endsWith('/api/implementation/propose'));
  await $('import-result').click();
  const response = await proposed;
  assert.equal(response.status(), 200);
  const change = await response.json();
  assert.equal(change.resultId, resultId);
  assert.equal(change.instructionId, instructionId);
  await page
    .locator('#ai-review')
    .getByText(/直接送信の結果は参照専用/)
    .waitFor();
  assert.equal(await page.locator('#ai-review input, #ai-review button').count(), 0);
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
  assert.equal(calls.filter((c) => c.method === 'turn/start').length, 1);
  await page.locator('#app-footer a[href^="/settings"]').click();
  await page.getByRole('link', { name: 'AI接続設定' }).click();
  await $('logout').click();
  await $('login').waitFor();
  assert.equal(calls.at(-1).method, 'account/logout');
});

browserTest('未接続のチャットから詳細を開き、キー設定と復帰で下書きだけを保持', async (t) => {
  const { c } = fixture(t);
  const previous = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  t.after(() => {
    if (previous !== undefined) process.env.ANTHROPIC_API_KEY = previous;
  });
  let url;
  const logs = [];
  t.mock.method(console, 'log', (line) => {
    if (line.startsWith('Dashboard: ')) url = new URL(line.slice(11));
    else logs.push(line);
  });
  let sends = 0;
  t.mock.method(globalThis, 'fetch', () => {
    sends++;
    throw new Error();
  });
  const srv = server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(url.origin + '/settings?view=menu' + url.hash);
  await page.locator('#claude-state:text("未設定")').waitFor();
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
    if (process.env.WDA_CONNECTION_SHOTS === '1')
      await page
        .locator('#connections')
        .screenshot({ path: 'docs/screens/connections/settings-' + width + '.png' });
  }
  await page.goto(url.origin + '/implementation-chat' + url.hash);
  await page.fill('#request', '保持する質問');
  await page.selectOption('#ai', 'Claude');
  assert.ok(await page.locator('#preview').isDisabled());
  const opened = context.waitForEvent('page');
  await page.click('#connect');
  const detail = await opened;
  await detail.setViewportSize({ width: 360, height: 900 });
  await detail.locator('#credentials summary').click();
  await detail.locator('#claude:text("未設定")').waitFor();
  assert.ok(
    await detail.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  if (process.env.WDA_CONNECTION_SHOTS === '1')
    await detail
      .locator('[data-panel=claude]')
      .screenshot({ path: 'docs/screens/connections/claude-360.png' });
  const key = 'synthetic-unshared-value';
  await detail.fill('#key', key);
  await detail.click('#setClaude');
  await detail.locator('#claude:text("設定済み")').waitFor();
  assert.equal(await detail.inputValue('#key'), '');
  assert.ok(!(await detail.content()).includes(key));
  // 戻る操作でタブ自体が閉じる。クリックの完了通知より先に閉じることがあるため、
  // タブの終了による中断だけを許し、必ずこのタブの終了を確かめる。
  await Promise.all([
    detail.waitForEvent('close', { timeout: 12000 }),
    detail
      .getByRole('button', { name: '元のチャットに戻る' })
      .click({ noWaitAfter: true })
      .catch((error) => {
        if (!/Target page, context or browser has been closed/.test(error.message)) throw error;
      }),
  ]);
  assert.ok(detail.isClosed());
  await page.bringToFront();
  await page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
  await page.locator('#connection:text("認証未確認")').waitFor();
  assert.equal(await page.inputValue('#request'), '保持する質問');
  assert.ok(await page.locator('#confirmation').isHidden());
  assert.equal(sends, 0);
  assert.ok(!JSON.stringify([logs, readProjects(c)]).includes(key));
});
