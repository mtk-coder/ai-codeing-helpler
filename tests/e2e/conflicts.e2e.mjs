import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { reply } from '../helpers/ai-provider.mjs';
import { conflictProject, request, resolved, spec } from '../helpers/conflicts.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { server } from '../../app/server/web.mjs';
import { settings } from '../../app/services/review/tools.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
// 画面の画像は、置き場所を指定したときだけ合成の案件から作る。
const shots = process.env.CONFLICT_SHOTS;

async function workspace(t, viewport = { width: 1280, height: 900 }) {
  const { c, compare } = await conflictProject(t);
  await compare();
  const provider = { answer: () => reply(resolved) };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls.push(JSON.parse(options.body));
    return provider.answer();
  });
  let base;
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) base = new URL(line.slice(11));
  });
  const srv = server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport });
  const problems = [];
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror', () => problems.push('例外'));
  page.on('console', (msg) => {
    if (/Content Security Policy/.test(msg.text())) problems.push('CSP');
  });
  page.on('request', (req) => {
    if (new URL(req.url()).origin !== base.origin) problems.push('外部通信');
  });
  const open = async (path) => {
    await page.goto(base.origin + path + base.hash);
    await page.locator('#conflicts article').first().waitFor();
  };
  const project = () => readProjects(c).projects[0];
  const shot = async (name) => {
    if (shots) await page.screenshot({ path: join(shots, name + '.png'), fullPage: true });
  };
  return { c, page, open, project, calls, provider, problems, shot };
}
const chat = '/implementation-chat?projectId=PROJECT-a&taskId=TASK-a';
const cards = (page) => page.locator('#conflicts article');
const named = (scope, name) => scope.getByRole('button', { name, exact: true });
const checkAxe = async (page) => {
  await page.evaluate(axe);
  const found = await page.evaluate(async () =>
    (await globalThis.axe.run('#conflicts')).violations.map((v) => v.id),
  );
  assert.deepEqual(found, []);
};
const wide = (page) =>
  page.locator('html').evaluate((node) => node.scrollWidth - node.clientWidth);

test('詳細から直し方を選び、AI の案を一部だけ承認して、再照合で矛盾が消えたことを示す', async (t) => {
  const { page, open, project, calls, provider, problems, shot } = await workspace(t);
  await open(chat);
  const panel = page.locator('#conflicts');
  const [first, second, third] = [0, 1, 2].map((i) => cards(page).nth(i));
  await first.getByText('10個以上の注文は10%引きにする。').first().waitFor();
  assert.match(await first.innerText(), /見出し「割引」\s4行目/);
  assert.match(await first.innerText(), /指示と仕様書で割引率の条件が違うため/);
  // 箇所が不明なことは、詳細を閉じたままでも見える。
  await third.getByText('食い違う箇所の両方は特定できません', { exact: false }).waitFor();
  await shot('1-詳細と直し方');
  await first.getByRole('radio', { name: 'チャットの指示を直す' }).check();
  await first.getByLabel('補足・条件（任意）').fill('仕様書に合わせる');
  await second.locator('summary').click();
  await second.getByRole('radio', { name: '自分で直し方を書く' }).check();
  await second.getByLabel('直し方（必須）').fill('仕様書を正とする');
  // 画面を移っても、途中の選択と入力は残る。
  await open('/review?view=impact');
  await open(chat);
  assert.equal(await first.getByLabel('補足・条件（任意）').inputValue(), '仕様書に合わせる');
  assert.ok(await second.getByRole('radio', { name: '自分で直し方を書く' }).isChecked());
  await panel.getByText('2件を選択中').waitFor();

  // 失敗しても入力は残り、自動で送り直さない。
  provider.answer = () => new Response('', { status: 529 });
  await named(panel, 'AI に修正案を作らせる').click();
  await named(panel, '承認して送信').waitFor();
  assert.equal(calls.length, 0);
  await shot('2-送信前の確認');
  await named(panel, '承認して送信').click();
  await panel.getByText('接続先が混雑しています', { exact: false }).waitFor();
  assert.equal(calls.length, 1);
  assert.equal(await first.getByLabel('補足・条件（任意）').inputValue(), '仕様書に合わせる');

  const edit = (conflict, before, after) => ({
    conflicts: [conflict], target: 'T1', before, after, reason: '仕様書の条件に合わせるため',
  });
  provider.answer = () =>
    reply({ edits: [edit('F1', '20%引き', '10%引き'), edit('F2', '3,000円', '5,000円')], unresolved: [] });
  await named(panel, 'AI に修正案を作らせる').click();
  await named(panel, '承認して送信').click();
  const accept = named(panel, 'チェックした変更を反映');
  await accept.waitFor();
  assert.ok(await accept.isDisabled());
  assert.equal(project().conflictFixes[Object.keys(project().conflictFixes)[0]].request, undefined);
  await panel.getByRole('checkbox', { name: /^変更 1/ }).check();
  await panel.getByText('1件 / 2件を承認').waitFor();
  await shot('3-修正案の差分と承認');
  await checkAxe(page);
  await accept.dblclick();
  await panel.getByText('1件を反映しました', { exact: false }).waitFor();
  await panel.getByRole('checkbox', { name: /^変更 1/ }).waitFor();
  const fix = () => Object.values(project().conflictFixes)[0];
  assert.deepEqual([fix().applied.length, fix().proposal.edits.length], [1, 1]);
  await panel.getByRole('checkbox', { name: /^変更 1/ }).check();
  await accept.click();
  await accept.waitFor({ state: 'detached' });
  assert.equal(fix().applied.length, 2);
  await shot('4-反映後と再照合の案内');

  provider.answer = () => reply(resolved);
  // 接続していない送信先のままなら、送信せずに足りない項目を示す。
  await named(panel, '直した内容で再照合へ進む').click();
  await page.locator('#status').getByText('足りない項目を補ってから', { exact: false }).waitFor();
  await page.locator('#ai').selectOption('Claude');
  await named(panel, '直した内容で再照合へ進む').click();
  await page.locator('#send').waitFor();
  const sent = calls.length;
  assert.equal(await page.locator('#request').inputValue(), request.replace('20%', '10%').replace('3,000', '5,000'));
  await page.locator('#send').click();
  await page.locator('#comparison').getByText('意味照合　矛盾なし').waitFor();
  assert.equal(calls.length, sent + 1);
  await panel.getByText('前回の矛盾はすべて消えました。').waitFor();
  await shot('5-再照合で解消');
  assert.deepEqual(problems, []);
});

test('Tool がオフでも、狭い画面とキーボードだけで仕様書を手入力で直せる', async (t) => {
  const { c, page, open, project, calls, problems, shot } = await workspace(t, { width: 360, height: 800 });
  updateProjects(c, (db) => settings(db, { ...settings(db), disabled: ['propose_conflict_fix'] }));
  await open('/review?view=impact&taskId=TASK-a');
  const panel = page.locator('#conflicts');
  await panel.getByText('propose_conflict_fix がオフ', { exact: false }).waitFor();
  assert.ok(await named(panel, 'AI に修正案を作らせる').isDisabled());
  const first = cards(page).first();
  const radio = first.getByRole('radio', { name: '仕様書「料金仕様書」を直す' });
  await radio.focus();
  await page.keyboard.press('Space');
  assert.ok(await radio.isChecked());
  const box = first.getByLabel('直した後の文　仕様書「料金仕様書」 4行目');
  await box.focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('10個以上の注文は20%引きにする。');
  await named(panel, '入力した内容で修正案を作る').focus();
  await page.keyboard.press('Enter');
  const change = panel.getByRole('checkbox', { name: /^変更 1/ });
  await change.waitFor();
  assert.equal(project().documents[0].content, spec);
  await change.focus();
  await page.keyboard.press('Space');
  await shot('6-狭い画面とToolオフ');
  assert.ok((await wide(page)) <= 0);
  await checkAxe(page);
  await named(panel, 'チェックした変更を反映').focus();
  await page.keyboard.press('Enter');
  await panel.getByText('1件を反映しました', { exact: false }).waitFor();
  assert.equal(project().documents[0].content, spec.replace('10%', '20%'));
  assert.equal(project().specRevisions['SPEC-a'].content, spec);
  // 反映で版が変わった矛盾は、再照合するまで古い箇所に反映しない。
  await panel.getByText('照合した後に変わった対象があります', { exact: false }).first().waitFor();
  assert.match(
    await panel.getByRole('link', { name: '実装チャットで再照合へ進む' }).getAttribute('href'),
    /^\/implementation-chat\?projectId=PROJECT-a&taskId=TASK-a#/,
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(problems, []);
});
