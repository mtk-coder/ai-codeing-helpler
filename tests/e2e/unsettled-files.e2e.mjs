import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { answer as edit } from '../helpers/ai-provider.mjs';
import { generated, propose, start } from '../helpers/implementation-context.mjs';

const secret = '本文は表示しない';
const odd = '.claude/設定 メモ & [1]#%.json';

async function open(t, width) {
  const app = await start(t);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (r) =>
    new URL(r.request().url()).origin === app.url.origin ? r.continue() : r.abort(),
  );
  const put = (path, text = secret) => {
    mkdirSync(join(app.root, path, '..'), { recursive: true });
    writeFileSync(join(app.root, path), text);
  };
  // 画面例の更新時だけ、合成データの画像を指定した場所へ保存する。
  const shot = async (name) => {
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
      name + ' が横にはみ出しています',
    );
    assert.ok(!(await page.locator('body').innerText()).includes(secret));
    if (process.env.UNSETTLED_SHOTS)
      await page.screenshot({ path: join(process.env.UNSETTLED_SHOTS, name + '-' + width + '.png') });
  };
  return { ...app, page, put, shot, errors, $: (id) => page.locator('#' + id) };
}

for (const width of [360, 1280])
  test(`原因のファイル名を示し、入力を残して同じ画面から適用まで進める ${width}px`, async (t) => {
    const { page, $, put, shot, errors, url, root, replies, sent } = await open(t, width);
    await page.goto(url.origin + '/implementation-chat' + url.hash);
    await $('implement').click();
    await $('ai').selectOption('Claude');
    await $('request').fill('見出しを直す');
    await $('all-files').click();
    await $('rules').locator('input').first().check();
    put(odd);
    for (let i = 0; i < 7; i++) put('.claude/commands/' + i + '.md');
    put('local.txt');
    await $('preview').click();
    await $('status').getByText('Git に未登録（8 件）').waitFor();
    const text = await $('status').innerText();
    assert.match(text, /^未送信です。入力と選択は残しています。/);
    assert.match(text, /\n・ほか 3 件\n/);
    assert.match(text, /編集後に未ステージ（1 件）\n・「local\.txt」\n直し方.*編集した内容は消えます/);
    assert.equal(await $('request').inputValue(), '見出しを直す');
    assert.ok(await $('rules').locator('input').first().isChecked());
    assert.ok(await $('preview').isEnabled());
    const focused = () => page.evaluate(() => globalThis.document.activeElement.id);
    assert.equal(await focused(), 'status');
    await shot('send-stop');
    writeFileSync(join(root, 'local.txt'), 'other');
    for (let i = 0; i < 7; i++) rmSync(join(root, '.claude/commands/' + i + '.md'));
    await $('preview').click();
    await $('status').getByText('・「' + odd + '」', { exact: false }).waitFor();
    assert.equal(sent.length, 0);

    appendFileSync(join(root, '.git/info/exclude'), '.claude/\n');
    replies.push(propose('note.txt'), generated(['note.txt', edit.patch]));
    for (const choose of [$('preview'), page.getByRole('button', { name: '差分生成を確認 C1', exact: true })]) {
      await choose.click();
      await $('payload').waitFor();
      await $('send').click();
    }
    const approval = $('approval');
    const take = approval.getByRole('button', { name: /取り込む/ });
    await take.waitFor();
    put('memo.txt');
    await take.click();
    await approval.getByText('・「memo.txt」', { exact: false }).waitFor();
    rmSync(join(root, 'memo.txt'));
    await take.click();
    const box = approval.locator('input[type=checkbox]');
    await box.check();
    put('memo.txt');
    const apply = approval.getByRole('button', { name: /選択分を承認/ });
    await apply.click();
    const stop = approval.getByRole('alert');
    await stop.getByText('同じ変更案のまま続けられます', { exact: false }).waitFor();
    assert.ok(await box.isChecked());
    assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), 'initial\n');
    await shot('approve-stop');
    rmSync(join(root, 'memo.txt'));
    await apply.click();
    await approval.getByText('すべて適用済み').waitFor();
    assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), 'updated\n');
    assert.ok(!JSON.stringify(sent).includes('.claude') && !JSON.stringify(sent).includes('memo.txt'));
    assert.deepEqual(errors, []);
  });

test('影響分析は保存し、実装チャットと実装支援の両方で次に止まることを先に示す', async (t) => {
  const { page, $, put, shot, errors, url, project } = await open(t, 360);
  put(odd);
  await page.goto(url.origin + '/implementation-chat?step=impact' + url.hash);
  await $('tracked').locator('input[value="note.txt"]').check();
  const before = project().impacts['TASK-a'].id;
  await $('analyze').click();
  await $('status').getByText('分析は保存しました。ただし', { exact: false }).waitFor();
  assert.match(await $('status').innerText(), /設定 メモ & \[1\]#%\.json/);
  assert.notEqual(project().impacts['TASK-a'].id, before);
  await $('status').scrollIntoViewIfNeeded();
  await shot('impact-caution');

  await page.goto(url.origin + '/review?view=impact' + url.hash);
  await $('targets').fill('note.txt');
  await $('analyze').click();
  const message = $('impl-message');
  await message.getByText('分析は保存しました。ただし', { exact: false }).waitFor();
  assert.match(await message.innerText(), /Git に未登録（1 件）\n・「/);
  await page.locator('#impl-message:focus').waitFor();
  await shot('review-impact-caution');
  assert.deepEqual(errors, []);
});
