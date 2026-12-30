import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { git, setup } from '../helpers/review.mjs';

test('引数なしで起動し、遅延・取消・登録・再利用・初期化をChromeで確認する', async (t) => {
  let child, browser;
  t.after(async () => {
    child?.kill();
    await browser?.close();
  });
  const { repo, aux } = setup(t);
  const root = realpathSync(repo);
  const directory = join(root, 'nested');
  const fresh = join(realpathSync(aux), '未管理　');
  mkdirSync(directory);
  mkdirSync(fresh);
  const cli = fileURLToPath(new URL('../../app/review.mjs', import.meta.url));
  child = spawn(process.execPath, [cli, 'serve'], {
    env: { ...process.env, HOME: aux, USERPROFILE: aux },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const [line] = await once(createInterface({ input: child.stdout }), 'line', {
    signal: AbortSignal.timeout(10000),
  });
  const url = new URL(line.split('Dashboard: ')[1]);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 360, height: 760 } });
  page.setDefaultTimeout(10000);
  const shared = (await fetch(new URL('/static/pages/projects/git-selection.js', url))).ok;
  await page.goto(url.origin + '/projects' + url.hash);
  const field = page.locator('[name=directory]');
  const button = page.locator('#select-git');
  const db = () =>
    page.evaluate(async () =>
      (
        await fetch('/api/projects', {
          headers: { Authorization: 'Bearer ' + globalThis.location.hash.slice(1) },
        })
      ).json(),
    );
  assert.equal((await db()).gitRoot, null);
  await field.fill(directory);
  const hold = Promise.withResolvers();
  await page.route('**/api/projects/git-preview', (r) => hold.resolve(r), { times: 1 });
  await button.click();
  const delayed = await hold.promise;
  await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
  await delayed.continue();
  await page.waitForFunction(() => !globalThis.document.querySelector('.columns').inert);
  assert.equal((await db()).projects.length, 0);
  const choose = async (path, accept, expected) => {
    await field.fill(path);
    if (shared) {
      await button.click();
      const dialog = page.locator('dialog');
      await dialog.waitFor();
      assert.ok((await dialog.textContent()).includes(expected));
      await dialog.locator(accept ? 'button:last-child' : 'button:first-of-type').click();
    } else {
      const opened = page.waitForEvent('dialog');
      const clicked = button.click();
      const dialog = await opened;
      assert.ok(dialog.message().includes(expected));
      if (accept) await dialog.accept();
      else await dialog.dismiss();
      await clicked;
    }
    await page.waitForFunction(() => !globalThis.document.querySelector('.columns').inert);
  };
  await choose(directory, false, root);
  assert.equal((await db()).projects.length, 0);
  await choose(directory, true, root);
  const first = await db();
  assert.equal(first.gitRoot, root);
  assert.equal(first.projects.length, 1);
  await choose(fresh, false, 'git init');
  assert.equal(existsSync(join(fresh, '.git')), false);
  await choose(fresh, true, 'git init');
  assert.equal((await db()).gitRoot, fresh);
  assert.throws(() => git(fresh, 'rev-parse', '--verify', 'HEAD'));
  await choose(directory, true, '再利用');
  const result = await db();
  assert.equal(result.projects.length, 2);
  assert.equal(result.activeProjectId, first.activeProjectId);
  assert.equal(result.gitRoot, root);
  assert.ok(existsSync(join(aux, '.coding-change-review', 'projects.sqlite')));
});
