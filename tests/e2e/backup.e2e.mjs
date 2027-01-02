import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { setup } from '../helpers/review.mjs';
import { isolated, serve } from '../helpers/sqlite.mjs';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

for (const width of [1280, 360])
  test('幅' + width + 'でキーボードだけで控えを作り、結果と失敗を近くに示す', async (t) => {
    const { aux, repo } = isolated(t, setup);
    const home = realpathSync(aux),
      folder = join(home, '控え置き場');
    mkdirSync(folder);
    const server = await serve(t, home);
    const created = await server.request('/api/projects', {
      action: 'create',
      name: '合成案件',
      directory: repo,
    });
    const { activeProjectId: projectId } = await created.json();
    const spec = await server.request('/api/design', {
      action: 'create',
      projectId,
      type: 'SPEC',
      title: '要件',
      sourceIds: [],
      content: '保存する。\npassword: hunter2X9z',
    });
    assert.equal(spec.status, 200);
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width, height: 800 }, bypassCSP: true });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(server.url.origin + '/settings?view=storage' + server.url.hash);
    const status = page.locator('#backup-status');
    const shot = (name) =>
      process.env.BACKUP_SHOTS &&
      page.screenshot({
        path: join(process.env.BACKUP_SHOTS, 'backup-' + name + '-' + width + '.png'),
        fullPage: true,
      });
    // 結果と操作した場所が同じ画面に収まり、横にはみ出さない。
    const visible = async (id) => {
      const box = await page.locator(id).boundingBox();
      assert.ok(box && box.y >= 0 && box.y < 800);
      const wide = await page.evaluate(() => {
        const { scrollWidth, clientWidth } = globalThis.document.documentElement;
        return scrollWidth - clientWidth;
      });
      assert.ok(wide <= 0);
    };
    const focused = () => page.evaluate(() => globalThis.document.activeElement.id);

    await page.locator('#backup-folder:enabled').waitFor();
    await page.locator('#backup-folder').focus();
    await page.keyboard.type(join(home, 'なし'));
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'backup-choose');
    await page.keyboard.press('Enter');
    await page.locator('#backup-status[data-state="error"]').waitFor();
    assert.match(await status.textContent(), /フォルダが見つかりません/);
    await visible('#backup-status');
    assert.deepEqual(readdirSync(folder), []);

    await page.locator('#backup-folder').fill(folder);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.locator('#backup-check').waitFor();
    assert.equal(await focused(), 'backup-create');
    await visible('#backup-create');
    const note = await page.locator('#backup-notes').textContent();
    assert.match(note, /控えに含まれます.*「合成案件」の仕様書・設計書など：.*1 か所/);
    assert.equal(note.includes('hunter2X9z'), false);
    await shot('confirm');
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'backup-cancel');
    await page.keyboard.press('Space');
    await page.getByText(/取り消しました。控えは/).waitFor();
    assert.deepEqual(readdirSync(folder), []);

    assert.equal(await focused(), 'backup-choose');
    await page.keyboard.press('Enter');
    await page.locator('#backup-check').waitFor();
    // 応答を止め、待つ間の表示が操作した場所の近くに見えることを確かめる。
    let release;
    const held = new Promise((resolve) => (release = resolve));
    await page.route('**/api/projects/backup', async (route) => {
      await held;
      await route.continue();
    });
    await page.keyboard.press('Enter');
    await page.getByText(/作成中です.*閉じずに待ってください/).waitFor();
    assert.equal(await focused(), 'backup-status');
    await visible('#backup-status');
    await shot('working');
    release();
    await page.locator('#backup-result').waitFor();
    assert.match(await status.textContent(), /控えができました/);
    await visible('#backup-status');
    const [name] = readdirSync(folder);
    const made = await page.locator('#backup-made').textContent();
    assert.ok(made.includes(join(folder, name)));
    assert.match(made, /日時.*場所.*大きさ.*KB/);
    assert.ok(existsSync(join(folder, name, 'projects.sqlite')));

    await page.locator('#backup-restore > summary').focus();
    await page.keyboard.press('Enter');
    await page.locator('#backup-steps li').first().waitFor();
    assert.ok((await page.locator('#backup-steps li').count()) >= 5);
    await visible('#backup-restore > summary');
    await shot('done');
    await page.addScriptTag({ content: axe });
    const problems = await page.evaluate(async () => {
      const { violations } = await globalThis.axe.run('#backup', {
        runOnly: ['wcag2a', 'wcag2aa'],
      });
      return violations.length;
    });
    assert.equal(problems, 0);
    await server.stop();
  });
