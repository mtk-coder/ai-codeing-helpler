import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { fixture, reply } from '../helpers/ai-provider.mjs';
import { setupAiNavigation } from '../helpers/ai-navigation.mjs';
import { server } from '../../app/server/web.mjs';

test('Claude の全文と対象をプレビュー後に一度だけ送信し結果をテキストで表示', async (t) => {
  const { c } = fixture(t);
  const original = process.env.ANTHROPIC_API_KEY;
  const key = 'synthetic-value';
  process.env.ANTHROPIC_API_KEY = key;
  t.after(() => {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  });
  let url;
  const calls = [];
  t.mock.method(console, 'log', (line) => {
    url = new URL(line.split('Dashboard: ')[1]);
  });
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    calls.push({ endpoint, payload: JSON.parse(options.body) });
    return reply();
  });
  const srv = server(c, 0);
  t.after(() => srv.close());
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 740 } });
  await setupAiNavigation(page);
  page.setDefaultTimeout(10000);
  const $ = (id) => page.locator('#' + id);
  const leaks = [];
  page.on('request', (request) => {
    if (
      new URL(request.url()).origin !== url.origin ||
      JSON.stringify([request.url(), request.headers(), request.postData()]).includes(key)
    )
      leaks.push(request.method());
  });
  await page.goto(url.origin + '/ai-rules.html' + url.hash);
  await $('ai').selectOption('Claude');
  await page.locator('#rules input').check();
  await $('allowed').fill('note.txt\nblocked.txt\nlocal.txt');
  await $('denied').fill('BLOCKED.txt');
  await $('request').fill('変更');
  await $('generate').click();
  const box = page.locator('#targets input');
  await box.waitFor();
  assert.equal(await box.count(), 1);
  assert.ok(!(await box.isChecked()));
  await box.check();
  await $('prepare').click();
  await $('payload').waitFor();
  assert.equal(calls.length, 0);
  await box.uncheck();
  assert.ok(await $('outgoing').isHidden());
  await box.check();
  await $('prepare').click();
  await $('payload').waitFor();
  const payload = JSON.parse(await $('payload').inputValue());
  assert.match(JSON.stringify(payload), /initial/);
  assert.doesNotMatch(JSON.stringify(payload), /blocked|local.txt|synthetic-value/i);
  await $('deliver').dblclick();
  await page.locator('#history summary').filter({ hasText: /成功/ }).waitFor();
  assert.deepEqual(calls, [{ endpoint: 'https://api.anthropic.com/v1/messages', payload }]);
  await page.locator('#history summary').click();
  assert.match(await page.locator('#history textarea').last().inputValue(), /<img src=x>/);
  assert.equal(await page.locator('#history img').count(), 0);
  assert.equal(await $('review').getAttribute('href'), '/' + url.hash);
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  assert.deepEqual(leaks, []);
});
