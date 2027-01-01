import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { fixture, reply, answer as edit } from '../helpers/ai-provider.mjs';
import { answer, candidate, clear, attachSpec } from '../helpers/chat-candidates.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { server } from '../../app/server/web.mjs';

test('資料付きの実装依頼で範囲未選択・新規の拒否と許可・範囲選択を画面から確認する', async (t) => {
  const { c } = fixture(t);
  const root = c.root;
  const added = 'docs/added.txt';
  updateProjects(c, (db) => {
    const p = db.projects[0];
    delete p.impacts;
    attachSpec(p);
    p.tasks[0].description = '見出しの作業';
    const table = {
      id: 'CHECKLIST-a',
      purpose: 'implementation',
      title: '実装観点',
      items: [{ id: 'ITEM-a', text: '範囲を確認する' }],
    };
    p.checklists = [table];
    p.records.push(table);
  });
  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-only';
  t.after(() => {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  });
  const both = {
    ...clear,
    candidates: [
      {
        ...candidate,
        targets: ['note.txt', added].map((path) => ({ path, functionName: 'ファイル全体' })),
      },
    ],
  };
  const result = answer(
    edit.patch +
      `diff --git a/${added} b/${added}\nnew file mode 100644\n--- /dev/null\n+++ b/${added}\n@@ -0,0 +1 @@\n+created <img>\n`,
    ['見出しの変更', '説明の追加'],
  );
  result.blocks[1].path = added;
  const replies = [both, both, result, clear];
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    calls.push(JSON.parse(options.body));
    return reply(replies[calls.length - 1]);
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
  page.setDefaultTimeout(45000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (r) =>
    new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort(),
  );
  const $ = (id) => page.locator('#' + id);
  const source = (id) => $('sources').locator('input[value="' + id + '"]');
  const step = (key) => page.locator('.screen-links a[data-screen="' + key + '"]').click();
  await page.goto(url.origin + '/implementation-chat' + url.hash);
  await $('ai').selectOption('Claude');
  await $('request').fill('見出しと説明を直す');
  assert.ok(await source('TASK-a').isChecked());
  await $('implement').click();

  // 相談と同じ欄を使う。前のモードの選択は引き継がず、変化する集計は出さない。
  const summary = $('extras').locator('summary').first();
  assert.match(await summary.innerText(), /0件[\s\S]*追加の資料なし/);
  await summary.click();
  assert.equal(await source('suggest_next_task:TASK-a').count(), 0);
  assert.equal(await source('check_phase_gate:PROJECT-a').count(), 0);
  const attach = async () => {
    if (!(await $('sources').isVisible())) await summary.click();
    // 選んでいないタスクは並ばないため、候補欄から加える。
    await $('task-choice').selectOption('TASK-a');
    await $('add-task').click();
    for (const id of ['SPEC-a', 'CHECKLIST-a', 'RULE-a']) await source(id).check();
    await $('materials').filter({ hasText: '範囲を確認する' }).waitFor();
  };
  await attach();
  assert.match(await $('target-scope').innerText(), /影響範囲は未選択.*すべてのファイルが対象/);
  await $('rules').locator('input').check();

  // 初期状態はオフ。共通のチェックボックスとキーボード操作を使う。
  const allow = page.getByRole('checkbox', { name: '新規ファイルの追加を許可' });
  assert.equal(await allow.isChecked(), false);
  const style = await allow.evaluate((box) => {
    const { appearance, width } = globalThis.getComputedStyle(box);
    return { appearance, width };
  });
  assert.deepEqual(style, { appearance: 'none', width: '20px' });

  await $('preview').click();
  await $('payload').waitFor();
  const coverage = await $('coverage').innerText();
  assert.match(coverage, /新規ファイルの追加\s禁止/);
  assert.match(coverage, /仕様書「仕様」、観点表「実装観点（実装）」/);
  assert.match(coverage, /対象 3 件 · 本文を送信 3 件 .*省略 0 件 .*除外 3 件/);
  assert.match(await $('destination').innerText(), /すべてのファイル 3 件/);
  assert.equal(calls.length, 0);
  const shown = JSON.parse(await $('payload').textContent());
  await $('send').click();
  await $('history').getByText(/許可していない新規ファイル/).waitFor();
  assert.deepEqual(calls[0], shown);
  const sent = calls[0].messages[0].content;
  assert.match(sent, /参考資料[\s\S]*見出しの作業[\s\S]*見出しを短くする[\s\S]*範囲を確認する/);
  assert.doesNotMatch(JSON.stringify(calls[0]), /config\.txt|\.env|binary\.txt|password|原本/);
  assert.equal(await $('comparison').isVisible(), false);
  assert.equal(existsSync(join(root, added)), false);

  // 許可すると送信確認からやり直す。資料の選択と依頼文は失敗後も残る。
  assert.ok(await source('SPEC-a').isChecked());
  await allow.focus();
  await page.keyboard.press('Space');
  assert.ok(await allow.isChecked());
  await $('preview').click();
  await $('payload').waitFor();
  assert.match(await $('coverage').innerText(), /新規ファイルの追加\s許可/);
  await $('send').click();
  const choose = $('comparison').getByRole('button', { name: '差分生成を確認 C1', exact: true });
  await choose.waitFor();
  assert.match(await $('comparison').innerText(), /新規 docs\/added\.txt/);
  await choose.click();
  await $('payload').waitFor();
  assert.match(await $('stage').innerText(), /C1 の差分生成/);
  assert.match(await $('coverage').innerText(), /採用案の影響\sリスク/);
  assert.match(await $('destination').innerText(), /新規 docs\/added\.txt · note\.txt/);
  await $('send').click();
  const approval = $('approval');
  await approval.getByRole('button', { name: /取り込む/ }).click();
  await approval.getByText('新規ファイル docs/added.txt').waitFor();
  assert.equal(calls.length, 3);
  assert.equal(await allow.isChecked(), false);
  assert.equal(await $('extras').locator('input:checked').count(), 0);
  // 新規ファイルだけを部分承認し、既存の変更は保留のまま残す。
  await approval.locator('fieldset').last().locator('input[type=checkbox]').check();
  await approval.getByRole('button', { name: /選択分を承認/ }).click();
  await approval.getByText(/保留 1 ブロック/).waitFor();
  assert.equal(readFileSync(join(root, added), 'utf8'), 'created <img>\n');
  assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), 'initial\n');
  await approval.locator('fieldset input[type=checkbox]').check();
  await approval.getByRole('button', { name: /選択分を承認/ }).click();
  await approval.getByText('すべて適用済み').waitFor();
  assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), 'updated\n');
  assert.equal(await page.locator('main img').count(), 0);

  // 影響範囲を選んだ場合は、その範囲だけを送る。
  await step('impact');
  await $('files').fill('note.txt');
  await $('tracked').locator('input').check();
  await $('analyze').click();
  await $('status').getByText(/分析しました/).waitFor();
  await step('chat');
  assert.match(await $('target-scope').innerText(), /選んだファイルに限定/);
  await $('request').fill('範囲内だけを直す');
  assert.match(await $('missing').innerText(), /送信ファイルの選択/);
  await $('targets').locator('input').check();
  await $('preview').click();
  await $('payload').waitFor();
  assert.doesNotMatch(await $('coverage').innerText(), /対象 \d+ 件/);
  const limited = JSON.parse(await $('payload').textContent()).messages[0].content;
  assert.match(limited, /許可（指定ファイル以外は禁止） \["note\.txt"\]/);
  assert.doesNotMatch(limited, /local\.txt|added\.txt/);
  await $('all-files').click();
  assert.ok(await $('confirmation').isHidden());
  assert.match(await $('target-scope').innerText(), /すべてのファイルが対象/);
  assert.equal(calls.length, 3);
  assert.equal(readProjects(c).projects[0].aiResults.length, 3);
  const width = await page.evaluate(() => globalThis.document.documentElement.scrollWidth);
  assert.ok(width <= 360, '横スクロール ' + width);
  assert.deepEqual(errors, []);
});
