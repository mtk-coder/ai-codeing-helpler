import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { browserTest } from '../helpers/browser-test.mjs';
import { fixture } from '../helpers/ai-provider.mjs';
import { mockCodex } from '../helpers/codex.mjs';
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
  t.after(() => srv.close());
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
  await page.locator('#ai-review').getByText(/直接送信の結果は参照専用/).waitFor();
  assert.equal(await page.locator('#ai-review input, #ai-review button').count(), 0);
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
  assert.equal(calls.filter((c) => c.method === 'turn/start').length, 1);
  await page.locator('#app-footer a[href^="/settings"]').click();
  await page.getByRole('link', { name: 'AI接続設定' }).click();
  await $('logout').click();
  await $('login').waitFor();
  assert.equal(calls.at(-1).method, 'account/logout');
});
