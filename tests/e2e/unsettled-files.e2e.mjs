import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { answer as edit } from '../helpers/ai-provider.mjs';
import { generated, propose, start } from '../helpers/implementation-context.mjs';
import { git, patch, planFile, run } from '../helpers/review.mjs';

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
  // 押した場所から動かさずに、案内の先頭が見え、読み上げの位置も案内にあることを確かめる。
  const seen = async (target) => {
    const state = await target.evaluate((node) => {
      const { top, left, bottom } = node.getBoundingClientRect();
      const doc = node.ownerDocument;
      const hit = doc.elementFromPoint(left + 2, top + 8);
      const { innerHeight } = doc.defaultView;
      return {
        top,
        whole: bottom < innerHeight + 1 || bottom - top > innerHeight - 96,
        hit: node.contains(hit),
        focused: doc.activeElement === node,
        // 閉じられる欄の中にあると、利用者が閉じたときに理由が見えなくなる。
        outside: !node.closest('details'),
      };
    });
    assert.ok(state.top > -1 && state.hit && state.whole && state.focused && state.outside, JSON.stringify(state));
  };
  // 別の窓から戻った場合と同じイベントを送り、再確認の完了まで待つ。
  const back = async () => {
    const checked = page.waitForResponse((r) => r.url().endsWith('/api/state'));
    await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
    await checked;
    await page.locator('#impl-work:not([hidden]):not([inert])').waitFor({ state: 'attached' });
  };
  return { ...app, page, put, shot, seen, back, errors, $: (id) => page.locator('#' + id) };
}

for (const width of [360, 1280])
  test(`原因のファイル名を示し、入力を残して同じ画面から適用まで進める ${width}px`, async (t) => {
    const { page, $, put, shot, seen, errors, url, root, replies, sent } = await open(t, width);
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
    await seen($('status'));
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
    await seen(approval.getByRole('alert'));
    rmSync(join(root, 'memo.txt'));
    await take.click();
    const box = approval.locator('input[type=checkbox]');
    await box.check();
    put('memo.txt');
    const apply = approval.getByRole('button', { name: /選択分を承認/ });
    await apply.click();
    const stop = approval.getByRole('alert');
    await stop.getByText('同じ変更案のまま続けられます', { exact: false }).waitFor();
    await seen(stop);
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
  const { page, $, put, shot, seen, back, errors, url, root, project } = await open(t, 360);
  put(odd);
  await page.goto(url.origin + '/implementation-chat?step=impact' + url.hash);
  await $('tracked').locator('input[value="note.txt"]').check();
  const before = project().impacts['TASK-a'].id;
  await $('analyze').click();
  await $('status').getByText('分析は保存しました。ただし', { exact: false }).waitFor();
  assert.match(await $('status').innerText(), /設定 メモ & \[1\]#%\.json/);
  assert.notEqual(project().impacts['TASK-a'].id, before);
  await seen($('status'));
  await shot('impact-caution');
  // 案内の先頭だけが画面の下端に見えている状態でも、全体が見える位置へ移す。
  await page.locator('#analyze:enabled').waitFor();
  await $('status').evaluate((node) => {
    const view = node.ownerDocument.defaultView;
    view.scrollBy(0, node.getBoundingClientRect().top - view.innerHeight + 120);
    node.ownerDocument.getElementById('analyze').click();
  });
  await $('status').getByText('確認中…').waitFor();
  await $('status').getByText('分析は保存しました。ただし', { exact: false }).waitFor();
  await seen($('status'));

  await page.goto(url.origin + '/review?view=impact' + url.hash);
  await $('targets').fill('note.txt');
  await $('analyze').click();
  const message = $('impl-message');
  await message.getByText('分析は保存しました。ただし', { exact: false }).waitFor();
  assert.match(await message.innerText(), /Git に未登録（1 件）\n・「/);
  await page.locator('#impl-message:focus').waitFor();
  await seen(message);
  await shot('review-impact-caution');
  put('second.txt');
  await back();
  await message.getByText('Git に未登録（2 件）', { exact: false }).waitFor();
  rmSync(join(root, '.claude'), { recursive: true });
  rmSync(join(root, 'second.txt'));
  await back();
  await message.getByText('止まる原因のファイルはなくなりました', { exact: false }).waitFor();
  assert.match(await message.innerText(), /影響分析からやり直して/);
  assert.doesNotMatch(await message.innerText(), /未登録|second|止まります/);
  await $('targets').fill('note.txt');
  await $('analyze').click();
  await message.getByText('影響候補を確認してください。', { exact: true }).waitFor();
  await back();
  await message.getByText('タスクと承認先を確認してください。', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

for (const width of [360, 1280])
  test(`工程承認で止まった理由が押した場所から見え、窓を移っても解消まで残る ${width}px`, async (t) => {
    const { page, $, put, shot, seen, back, errors, url, root, impact } = await open(t, width);
    const aux = mkdtempSync(join(tmpdir(), 'unsettled-plan-'));
    t.after(() => rmSync(aux, { recursive: true, force: true }));
    git(root, 'add', '-A');
    git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'ready');
    await impact({ targets: [{ file: 'note.txt' }] });
    run(root, 'start', planFile(aux));
    run(root, 'propose', 'prepare', patch(aux, root, 'initial\n', 'edit\n'));
    await page.goto(url.origin + '/review?view=cli' + url.hash);
    const press = async () => {
      await $('confirmed').check();
      await $('apply').scrollIntoViewIfNeeded();
      await $('apply').click();
    };
    put('memo.txt');
    await press();
    const message = $('message');
    await message.getByText('・「memo.txt」', { exact: false }).waitFor();
    await page.locator('#confirmed:enabled').waitFor();
    await seen(message);
    await shot('plan-stop');
    await back();
    await message.getByText('・「memo.txt」', { exact: false }).waitFor();
    assert.match(await message.innerText(), /archive <repo> --unfinished/);
    rmSync(join(root, 'memo.txt'));
    await back();
    await message.getByText('止まる原因のファイルはなくなりました', { exact: false }).waitFor();
    assert.doesNotMatch(await message.innerText(), /memo\.txt/);
    await shot('plan-resolved');
    // 別の原因で止まった場合も、理由が見える位置に出る。古い案内は戻さない。
    writeFileSync(join(root, 'local.txt'), 'staged\n');
    git(root, 'add', 'local.txt');
    await press();
    await message.getByText('変わっています', { exact: false }).waitFor();
    await page.locator('#confirmed:enabled').waitFor();
    await seen(message);
    assert.doesNotMatch(await message.innerText(), /なくなりました|直し方/);
    git(root, 'restore', '--staged', '--worktree', 'local.txt');
    await press();
    await message.getByText('適用しました: prepare').waitFor();
    assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), 'edit\n');
    assert.deepEqual(errors, []);
  });

for (const width of [360, 1280])
  test(`実装支援の取込と承認で止まった案内が見え、選び直しの案内も窓を移って残る ${width}px`, async (t) => {
    const { page, $, put, shot, seen, back, errors, url, root, ...app } = await open(t, width);
    await app.impact({ targets: [{ file: 'note.txt' }] });
    const extra = { targetPaths: ['note.txt'] };
    const { comparisonId } = await app.send(extra, propose('note.txt'));
    const { resultId } = await app.send(
      { ...extra, comparisonId, candidateId: 'C1' },
      generated(['note.txt', edit.patch]),
    );
    await page.goto(url.origin + '/review?view=proposal&taskId=TASK-a' + url.hash);
    const message = $('impl-message');
    const { instructionId } = app.project().aiResults.find((row) => row.resultId === resultId);
    await $('instruction').selectOption(instructionId);
    await $('ai-result').selectOption(resultId);
    await $('checklist').selectOption('CHECKLIST-a');
    put('memo.txt');
    await $('import-result').click();
    await message.getByText('・「memo.txt」', { exact: false }).waitFor();
    await page.locator('#impl-message:focus').waitFor();
    await seen(message);
    rmSync(join(root, 'memo.txt'));
    await $('import-result').click();
    const box = $('ai-review').locator('input[type=checkbox]');
    await box.check();
    put('memo.txt');
    const apply = $('ai-review').getByRole('button', { name: /選択分を承認/ });
    await apply.click();
    await message.getByText('承認するブロックは選び直してください。', { exact: false }).waitFor();
    await page.locator('#impl-message:focus').waitFor();
    await seen(message);
    assert.ok(!(await box.isChecked()));
    await shot('review-approve-stop');
    await back();
    await message.getByText('承認するブロックは選び直してください。', { exact: false }).waitFor();
    assert.match(await message.innerText(), /・「memo\.txt」/);
    rmSync(join(root, 'memo.txt'));
    await back();
    await message.getByText('止まる原因のファイルはなくなりました', { exact: false }).waitFor();
    assert.match(await message.innerText(), /選び直してください/);
    assert.doesNotMatch(await message.innerText(), /memo\.txt/);
    await box.check();
    await apply.click();
    await message.getByText('すべて適用しました').waitFor();
    assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), 'updated\n');
    assert.deepEqual(errors, []);
  });

for (const [width, height] of [
  [360, 800],
  [1280, 720],
])
  test(`窓に戻って外れた AI 結果を、どこで選び直すか示し、選び直すと消す ${width}px`, async (t) => {
    const { page, $, put, shot, back, errors, url, root, ...app } = await open(t, width);
    await page.setViewportSize({ width, height });
    await app.impact({ targets: [{ file: 'note.txt' }] });
    const extra = { targetPaths: ['note.txt'] };
    const { comparisonId } = await app.send(extra, propose('note.txt'));
    const { resultId } = await app.send(
      { ...extra, comparisonId, candidateId: 'C1' },
      generated(['note.txt', edit.patch]),
    );
    const { instructionId } = app.project().aiResults.find((row) => row.resultId === resultId);
    await page.goto(url.origin + '/review?view=proposal&taskId=TASK-a' + url.hash);
    await $('instruction').selectOption(instructionId);
    await $('checklist').selectOption('CHECKLIST-a');
    const notice = $('reselect');
    const choose = async () => {
      await $('ai-result').selectOption(resultId);
      assert.equal(await notice.innerText(), '');
      assert.equal(await $('result-note').innerText(), '');
      assert.ok(await $('import-result').isEnabled());
    };
    // 全文が見えていて、上に固定した欄や別の要素に隠れていないこと。
    const visible = async (name) => {
      await notice.getByText('選び直してください', { exact: false }).waitFor();
      await page.waitForTimeout(200);
      const state = await notice.evaluate((node) => {
        const { top, bottom, left, right } = node.getBoundingClientRect();
        const { innerHeight, innerWidth } = node.ownerDocument.defaultView;
        const hit = (y) => node.contains(node.ownerDocument.elementFromPoint(left + 2, y));
        return { top, bottom, inside: top >= 0 && bottom <= innerHeight && left >= 0 && right <= innerWidth,
          hit: hit(top + 4) && hit(bottom - 4) };
      });
      assert.ok(state.inside && state.hit, name + ' ' + JSON.stringify(state));
      await shot(name);
    };
    await choose();
    put('memo.txt');
    for (let i = 0; i < 6; i++) put('.claude/commands/' + i + '.md');
    put('local.txt');
    await $('import-result').click();
    await $('impl-message').getByText('・「local.txt」', { exact: false }).waitFor();
    await page.locator('#impl-message:focus').waitFor();
    // 止まる原因が多く案内が長いままでも、選び直しは画面内に出る。
    await back();
    await visible('reselect-top');
    const text = await notice.innerText();
    assert.match(text, /選択が外れました/);
    assert.match(text, /「変更案の登録」の手順4「この指示の AI 成功結果」/);
    assert.ok(text.includes(resultId));
    assert.equal(await $('ai-result').inputValue(), '');
    assert.equal(await $('instruction').inputValue(), instructionId);
    assert.ok(await $('import-result').isDisabled());
    rmSync(join(root, 'memo.txt'));
    rmSync(join(root, '.claude'), { recursive: true });
    git(root, 'restore', '--', 'local.txt');
    // 選び直すまでは、もう一度窓を移っても残す。下の操作欄から戻った場合も見える。
    await $('import-result').scrollIntoViewIfNeeded();
    await back();
    await $('impl-message').getByText('止まる原因のファイルはなくなりました', { exact: false }).waitFor();
    await visible('reselect-resolved');
    assert.ok((await $('result-note').innerText()).includes('選択が外れました'));
    await choose();
    // 選択したまま下の操作欄で窓を移っても、戻ったときに見える。
    await $('import-result').scrollIntoViewIfNeeded();
    await back();
    await visible('reselect-bottom');
    // 読み込みのボタンで指示の選択も変わる場合は、指示から選び直せる。
    await choose();
    await $('load-project').click();
    await visible('reselect-reload');
    await $('instruction').selectOption(instructionId);
    await choose();
    await $('checklist').selectOption('CHECKLIST-a');
    await $('import-result').click();
    await $('ai-review').locator('input[type=checkbox]').waitFor();
    await back();
    await $('impl-message').getByText('タスクと承認先を確認してください。', { exact: true }).waitFor();
    assert.equal(await notice.innerText(), '');
    assert.deepEqual(errors, []);
  });
