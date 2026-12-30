import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { context } from '../../app/integrations/git.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { setup, launch } from '../helpers/review.mjs';

test(
  '共通ナビから作業対象を選び、指定行の照合・変更後の再確認・切替を行う',
  {
    skip:
      !existsSync(new URL('../../front/layouts/nav.js', import.meta.url)) &&
      '共通ナビの配信ルート導入後に実行',
  },
  async (t) => {
    const { repo, aux } = setup(t);
    const c = context(repo);
    const spec = { id: 'SPEC-s', title: '入力条件', specIds: ['SPEC-s'] };
    updateProjects(c, (db) => {
      db.projects.push(
        {
          id: 'a',
          name: '登録',
          directory: repo,
          records: [spec],
          links: [],
          documents: [
            { ...spec, type: 'SPEC', content: '空欄なら拒否' },
            { id: 'd', type: 'DESIGN', title: '保存', content: '許可', specIds: [spec.id] },
            { id: 'f', type: 'FLOW', title: '分岐', content: '空欄', sourceIds: ['d'] },
          ],
        },
        { id: 'b', name: '新規', directory: aux, records: [], links: [] },
      );
    });
    const { url } = await launch(t, repo);
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
    page.setDefaultTimeout(6000);
    let leaked = false;
    page.on('request', (req) => {
      if (new URL(req.url()).search.includes(url.hash.slice(1))) leaked = true;
    });
    try {
      await page.goto(url.origin + '/consistency' + url.hash);
      await page.locator('#projects').waitFor();
      const nav = page.locator('#app-nav');
      await nav.locator('a[aria-current="page"]').filter({ hasText: '文書整合性' }).waitFor({state:'attached'});
      await page.locator('.menu-toggle').click();
      await nav.getByRole('link', { name: 'プロジェクト管理' }).click();
      await page.locator('#editor').waitFor({ state: 'attached' });
      assert.equal(new URL(page.url()).pathname, '/projects');
      await page.goBack();
      await page.locator('#projects').waitFor();
      await page.locator('#app-project').selectOption('a');
      await page.locator('#extract').waitFor();
      await page.locator('#extract').press('Enter');
      await page.locator('#related').getByText(/分岐/).waitFor();
      await page.locator('#compare').press('Enter');
      await page.locator('.different').waitFor();
      assert.match(await page.locator('#results').innerText(), /分岐/);
      assert.match(await page.locator('#results').innerText(), /更新案/);
      await page.locator('#add').click();
      const row = page.locator('fieldset').last();
      await row.locator('.from').selectOption('f');
      await row.locator('.path').fill('src/save.js');
      await row.locator('.start').fill('42');
      await row.locator('.content').fill('return;');
      await row.locator('.expected').fill('return;');
      await page.locator('#compare').click();
      await page.locator('.match').waitFor();
      assert.match(await page.locator('#results').innerText(), /42 行目/);
      updateProjects(c, (db) => {
        db.projects[0].documents[0].content = '変更後';
      });
      await page.locator('#again').press('Enter');
      await page.locator('.stale').waitFor();
      assert.equal(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        ),
        true,
      );
      page.once('dialog', dialog => dialog.accept());
      await page.locator('#app-project').selectOption('b');
      await page.getByText(/仕様書がありません/).waitFor();
      assert.equal(await page.locator('#results').textContent(), '');
      assert.equal(await page.locator('fieldset').count(), 0);
      assert.equal(leaked, false);
    } catch (error) {
      const line = /\.e2e\.mjs:(\d+):/.exec(error.stack)?.[1];
      assert.fail('ブラウザ操作の検証に失敗しました。テスト行 ' + line);
    }
  },
);
