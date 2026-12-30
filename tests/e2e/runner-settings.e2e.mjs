import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { setup, launch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { updateProjects, readProjects } from '../../app/storage/projects.mjs';

test('設定は混在案件を検出し手動値・切替・実行許可を分離する', async (t) => {
  const { repo } = setup(t),
    other = setup(t);
  const c = context(repo);
  const web = join(repo, 'web');
  mkdirSync(web);
  writeFileSync(
    join(web, 'package.json'),
    JSON.stringify({ scripts: { test: 'touch marker' }, packageManager: 'pnpm@9' }),
  );
  writeFileSync(join(web, 'math.ts'), 'export class Price {}');
  writeFileSync(join(repo, 'pytest.ini'), '[pytest]');
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects.push(
      ...[repo, other.repo].map((directory, i) => ({
        directory,
        id: i ? 'PROJECT-b' : 'PROJECT-a',
        name: i ? '別件' : '混在',
        records: [],
        links: [],
      })),
    );
  });
  const { url } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(15000);
  page.on('dialog', (dialog) => dialog.accept());
  const errors = [];

  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (r) =>
    new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort(),
  );
  const $ = (id) => page.locator('#' + id);
  await page.goto(url.origin + '/settings' + url.hash);
  await $('runner-status')
    .getByText(/件の候補/)
    .waitFor();
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  assert.match(await $('runner-options').textContent(), /Python/);
  const option = $('runner-options')
    .locator('option')
    .filter({ hasText: /web.*TypeScript.*pnpm run test/ });
  await $('runner-options').selectOption(await option.getAttribute('value'));
  await $('runner-use').click();
  assert.equal(await $('runner-test').inputValue(), '["pnpm","run","test"]');
  await $('runner-language').fill('manual');
  await $('runner-image').fill('sha256:' + '1'.repeat(64));
  await $('runner-approved').check();
  writeFileSync(join(web, 'package.json'), JSON.stringify({ scripts: { test: 'touch changed' } }));
  await $('runner-detect').click();
  await $('tool-status').getByText('再検出しました。').waitFor();
  assert.equal(await $('runner-language').inputValue(), 'manual');
  assert.equal(await $('runner-approved').isChecked(), false);
  await $('runner-approved').check();
  await $('save-tools').click();
  await $('tool-status')
    .getByText(/保存しました/)
    .waitFor();
  assert.equal(readProjects(c).projects[0].toolSettings.runner.language, 'manual');
  await $('app-project').selectOption('PROJECT-b');
  await $('runner-status')
    .getByText(/未検出/)
    .waitFor();
  assert.equal(await $('runner-language').inputValue(), '');
  assert.equal(await $('runner-approved').isChecked(), false);
  await $('app-project').selectOption('PROJECT-a');
  await $('runner-status')
    .getByText(/件の候補/)
    .waitFor();
  assert.equal(await $('runner-language').inputValue(), 'manual');
  await $('runner-cwd').fill('.');
  assert.equal(await $('runner-approved').isChecked(), false);
  assert.ok(!existsSync(join(web, 'marker')) && !existsSync(join(web, 'changed')));
  assert.deepEqual(errors, []);
});
