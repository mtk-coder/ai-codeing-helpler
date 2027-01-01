import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { envelope, fixture, thinking } from '../helpers/ai-provider.mjs';
import { attachSpec, clear } from '../helpers/chat-candidates.mjs';
import { browserTest } from '../helpers/browser-test.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { server } from '../../app/server/web.mjs';

browserTest('相談と実装依頼の両方でセキュリティのタスクを送信し、失敗の理由と入力を残す', async (t) => {
  const { c } = fixture(t, 'const token = req.headers.token;\n');
  updateProjects(c, (db) => {
    db.selectionRevision ??= 0;
    const project = db.projects[0];
    attachSpec(project);
    project.documents[0].content = 'ログイン失敗時はパスワードの正誤を表示しない';
    project.tasks[0].description = '認証の抜けを直す';
    project.impacts['TASK-a'].direct = [{ file: 'note.txt' }];
    project.checklists = [
      {
        id: 'CHECKLIST-a',
        title: '範囲',
        purpose: 'implementation',
        items: [{ id: 'ITEM-a', text: '認証情報を出力しない' }],
      },
    ];
  });
  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-security-only';
  t.after(() => {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  });
  const calls = [];
  let respond;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    calls.push(JSON.parse(options.body));
    return respond();
  });
  let url;
  t.mock.method(console, 'info', () => {});
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) url = new URL(line.slice(11));
  });
  const srv = server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort(),
  );
  const $ = (id) => page.locator('#' + id);
  const status = (text) => $('status').getByText(text).waitFor();
  await page.goto(url.origin + '/implementation-chat' + url.hash);
  await $('extras').getByText(/認証の抜けを直す/).first().waitFor({ state: 'attached' });
  await $('ai').selectOption('Claude');
  const request = 'ログインの認証とパスワード検証の脆弱性を直し、token の期限切れを拒否したい';
  await $('request').fill(request);
  const task = $('sources').locator('input[value="TASK-a"]');

  respond = () => envelope([], 'refusal');
  await $('preview').click();
  await status(/見送りました.*故障ではありません/);
  assert.equal(await $('request').inputValue(), request);
  assert.ok(await task.isChecked());

  // 値を含む質問は従来どおり送信前に止め、直して続けられる。
  await $('request').fill('パスワードは hunter2 です');
  await $('preview').click();
  await status(/値を伏せ字/);
  assert.equal(calls.length, 1);
  assert.ok(await task.isChecked());

  // 以前の検査をすり抜けた形も、相談では送信前に止まる。
  for (const secret of ['Password for admin: hunter2x9', 'user,password\nadmin,hunter2x9']) {
    await $('request').fill(secret);
    await $('preview').click();
    await status(/値を伏せ字/);
    await $('preview').and(page.locator(':enabled')).waitFor();
  }
  assert.equal(calls.length, 1);

  // 英字だけの値は判断できないため、箇所を示して確認を求める。
  await $('request').fill('password foobarbaz');
  await $('preview').click();
  await $('doubts').getByText(/質問\s1行目/).waitFor();
  assert.doesNotMatch(await $('doubts').innerText(), /foobarbaz/);
  assert.equal(calls.length, 1);

  await $('request').fill(request);
  assert.ok(await $('doubts').isHidden());
  const text = '認証の前にトークンの期限を検証し、error の詳細は表示しません。';
  respond = () => envelope([thinking, { type: 'text', text }]);
  await $('preview').click();
  await $('history').getByText(text).waitFor();
  assert.equal(calls.length, 2);
  assert.match(calls[1].messages[0].content, /認証の抜けを直す/);

  await $('implement').click();
  await $('targets').locator('input[value="note.txt"]').check();
  if (!(await $('rules').locator('input').isChecked())) await $('rules').locator('input').check();
  await $('request').fill(request);
  const send = async () => {
    await $('preview').click();
    await $('payload').waitFor();
    await $('send').click();
  };
  respond = () => new Response('', { status: 429 });
  await send();
  await status(/利用量の上限/);
  assert.equal(await $('request').inputValue(), request);
  assert.ok(await $('targets').locator('input[value="note.txt"]').isChecked());
  // 受け付けられなかった依頼は、入力を変えずに確認から送り直せる。
  respond = () => envelope([thinking, { type: 'text', text: JSON.stringify(clear) }]);
  await send();
  await $('comparison').getByRole('button', { name: '差分生成を確認 C1', exact: true }).waitFor();
  assert.equal(calls.length, 4);
  assert.match(calls[3].messages[0].content, /const token = req\.headers\.token/);

  await $('request').fill('Password for admin: hunter2x9');
  await $('preview').click();
  await status(/値を伏せ字|伏せ字にして/);
  await $('request').fill('見出しを直す\npassword foobarbaz');
  await $('preview').click();
  await $('doubts').getByText(/依頼文\s2行目/).waitFor();
  assert.doesNotMatch(await $('payload').textContent(), /foobarbaz/);
  assert.ok(await $('send').isDisabled());
  assert.equal(calls.length, 4);
  await $('doubts').getByRole('checkbox').check();
  await $('send').click();
  await $('comparison').getByRole('button', { name: '差分生成を確認 C1', exact: true }).waitFor();
  assert.equal(calls.length, 5);
  assert.deepEqual(errors, []);
});
