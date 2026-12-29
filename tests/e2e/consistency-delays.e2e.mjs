import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { context } from '../../app/integrations/git.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { setup, launch } from '../helpers/review.mjs';

for (const delay of ['再照合POST', '最終確認GET']) {
  test(
    delay + 'の応答待ちに別タブで切り替え、復帰後は新しい対象だけを表示する',
    {
      skip:
        !existsSync(new URL('../../front/layouts/nav.js', import.meta.url)) &&
        '共通ナビ導入後に実行',
    },
    async (t) => {
      const { repo, aux } = setup(t);
      updateProjects(context(repo), (db) => {
        db.activeProjectId = 'a';
        for (const [id, directory] of [
          ['a', repo],
          ['b', aux],
        ]) {
          const spec = { id: 'SPEC-s', title: '仕様' + id, specIds: ['SPEC-s'] };
          db.projects.push({
            id,
            name: '案件' + id,
            directory,
            records: [spec],
            links: [],
            documents: [
              { ...spec, type: 'SPEC', content: '条件' + id },
              {
                id: 'd',
                type: 'DESIGN',
                title: '設計' + id,
                content: '処理' + id,
                specIds: [spec.id],
              },
            ],
          });
        }
      });
      const { url } = await launch(t, repo);
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
      });
      t.after(() => browser.close());
      const page = await (await browser.newContext()).newPage();
      page.setDefaultTimeout(8000);
      const other = await page.context().newPage();
      other.setDefaultTimeout(8000);
      try {
        await other.goto(url.origin + '/consistency' + url.hash);
        await other.locator('#extract').waitFor();
        await page.bringToFront();
        await page.goto(url.origin + '/consistency' + url.hash);
        await page.locator('#extract').click();
        await page.locator('#compare').click();
        await page.locator('.different').waitFor();
        const held = Promise.withResolvers();
        let posted = false;
        await page.route('**/api/*', (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === '/api/consistency') posted = true;
          if (posted && path === (delay === '再照合POST' ? '/api/consistency' : '/api/projects')) {
            posted = false;
            held.resolve(route);
          } else return route.continue();
        });
        await page.locator('#again').click();
        const timer = setTimeout(() => held.reject(new Error('応答の保留に失敗')), 8000);
        const route = await held.promise.finally(() => clearTimeout(timer));
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await page.unroute('**/api/*');
        await other.bringToFront();
        await other.locator('#app-project').selectOption('b');
        await other.locator('#project').getByText(/案件b/).waitFor();
        // 切替通知による再読み込みで既に破棄された通信は再送しない。
        await route.fulfill({ response }).catch(() => {});
        await page.bringToFront();
        await page.locator('#project').getByText(/案件b/).waitFor();
        assert.equal(await page.locator('#app-project').inputValue(), 'b');
        assert.match(await page.locator('#spec').innerText(), /仕様b/);
        assert.equal(await page.locator('#results').textContent(), '');
        assert.equal(await page.locator('#checks').textContent(), '');
        await page.locator('#extract').click();
        await page.locator('#compare').click();
        await page.locator('.different').waitFor();
        assert.match(await page.locator('#results').innerText(), /処理b/);
        assert.doesNotMatch(await page.locator('main').innerText(), /案件a|仕様a|処理a/);
        // サーバーで切替が完了した後、画面には応答が届かない場合。
        const pending = Promise.withResolvers();
        await page.route('**/api/projects', (post) => pending.resolve(post), { times: 1 });
        await page.locator('#app-project').selectOption('a');
        const post = await pending.promise;
        assert.equal(post.request().method(), 'POST');
        assert.equal(
          await page.locator('#app-nav').getAttribute('data-project-state'),
          'switching',
        );
        assert.equal(await page.locator('#project').textContent(), '');
        assert.equal(await page.locator('#results').textContent(), '');
        assert.ok(await page.locator('#selection').isHidden());
        assert.ok(await page.locator('#reload').isDisabled());
        assert.equal((await post.fetch()).status(), 200);
        await post.abort();
        await page.locator('#project').getByText(/案件a/).waitFor();
        assert.equal(await page.locator('#app-project').inputValue(), 'a');
        assert.match(await page.locator('#spec').innerText(), /仕様a/);
        assert.equal(await page.locator('#checks').textContent(), '');
        // 切替とその後の作業対象取得の両方が失敗した場合。
        await page.route('**/api/projects', (request) => request.abort(), { times: 2 });
        await page.locator('#app-project').selectOption('b');
        await page.locator('#app-nav[data-project-state=error]').waitFor();
        assert.equal(await page.locator('#project').textContent(), '');
        assert.equal(await page.locator('#spec').textContent(), '');
        assert.ok(await page.locator('#selection').isHidden());
        assert.ok(await page.locator('#reload').isDisabled());
      } catch (error) {
        const line = /\.e2e\.mjs:(\d+):/.exec(error.stack)?.[1];
        assert.fail('ブラウザ操作の検証に失敗しました。テスト行 ' + line);
      }
    },
  );
}
