import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { context } from '../../app/integrations/git.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { setup, launch } from '../helpers/review.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

async function checkSlowPolling(t, page, directPost, delay) {
  const old = page.locator('#results');
  const start = Date.now();
  if (delay === '手動再照合後の旧応答') {
    const held = Promise.withResolvers();
    await page.route('**/api/projects', (route) => held.resolve(route), { times: 1 });
    const timer = setTimeout(() => held.reject(new Error('定期確認がありません')), 8000);
    const route = await held.promise.finally(() => clearTimeout(timer));
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await directPost('/api/design', {
      action: 'update',
      projectId: 'a',
      id: 'DESIGN-d',
      title: '変更後の設計',
      content: '新しい処理',
    });
    await page.locator('#again').click();
    await old.getByText('新しい処理', { exact: true }).waitFor();
    assert.match(await old.innerText(), /変更後の設計/);
    await route.fulfill({ response }).catch(() => {});
    await sleep(150);
    const preserved = (await old.textContent()).includes('新しい処理');
    t.diagnostic('旧GET配送後の新結果保持 ' + preserved);
    assert.ok(preserved);
    assert.match(await page.locator('.to').textContent(), /変更後の設計/);
    return;
  }
  let count = 0;
  let blocked = delay === '確認期限超過';
  const paused = [];
  await page.route('**/api/projects', async (route) => {
    try {
      if (blocked) {
        paused.push(route);
        return;
      }
      if (delay === '定期GET全件遅延' && (await old.textContent())) {
        count++;
        const response = await route.fetch();
        await sleep(4500);
        await route.fulfill({ response });
      } else await route.continue();
    } catch {
      await route.abort().catch(() => {});
    }
  });
  await directPost('/api/projects', { action: 'switch', id: 'b' });
  if (blocked) {
    await page
      .locator('#message')
      .getByText(/確認がタイムアウト/)
      .waitFor({ timeout: 11000 });
    t.diagnostic('旧表示の停止 ' + (Date.now() - start) + ' ms');
    assert.equal(await old.textContent(), '');
    assert.ok(await page.locator('#editor').isHidden());
    assert.ok(await page.locator('#selection').isHidden());
    assert.equal(await page.locator('#project').textContent(), '');
    assert.equal(paused.length, 2);
    blocked = false;
  }
  const current = page.locator('#project').getByText(/案件b/);
  const synced = await current.waitFor({ timeout: 10000 }).then(
    () => true,
    () => false,
  );
  t.diagnostic(
    delay +
      ' 同期 ' +
      synced +
      '、経過 ' +
      (Date.now() - start) +
      ' ms、旧結果残存 ' +
      Boolean(await old.textContent()),
  );
  assert.ok(synced);
  if (delay === '定期GET全件遅延') assert.equal(count, 2);
  for (const route of paused) await route.abort().catch(() => {});
  assert.equal(await old.textContent(), '');
  assert.equal(await page.locator('#app-project').inputValue(), 'b');
  await page.locator('#extract').click();
  await page.locator('#compare').click();
  await old.getByText('処理b', { exact: true }).waitFor();
}

async function checkSilentSwitch(t, page, directPost, delay) {
  const hold = delay !== '連続入力';
  const pending = Promise.withResolvers();
  let delivered = 0;
  if (hold) {
    await page.route('**/api/projects', (route) => pending.resolve(route), { times: 1 });
  } else {
    await page.route(
      '**/api/projects',
      async (route) => {
        try {
          const response = await route.fetch();
          await sleep(400);
          await route.fulfill({ response });
          delivered++;
        } catch {
          await route.abort().catch(() => {});
        }
      },
      { times: 2 },
    );
    await page.locator('.expected').focus();
  }
  const beforePost = delay === '事前GET保留';
  if (beforePost) await page.locator('#again').click();
  const timer =
    hold && setTimeout(() => pending.reject(new Error('確認待ちがタイムアウトしました。')), 8000);
  const route = hold ? await pending.promise.finally(() => clearTimeout(timer)) : null;
  const response = await route?.fetch();
  if (response) assert.equal((await response.json()).activeProjectId, 'a');
  await directPost('/api/projects', { action: 'switch', id: 'b' });
  const start = Date.now();
  const current = page.locator('#project').getByText(/案件b/);
  if (beforePost) {
    const received = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/consistency');
    await route.fulfill({ response });
    const status = (await received).status();
    t.diagnostic('切替後の照合 HTTP ' + status);
    assert.equal(status, 409);
  } else if (!hold) {
    const typing = page.keyboard.type('x'.repeat(50), { delay: 100 });
    const elapsed = await current.waitFor({ timeout: 5000 }).then(
      () => Date.now() - start,
      () => null,
    );
    await typing;
    t.diagnostic(
      '入力中の遅延応答 ' +
        delivered +
        ' 件、同期 ' +
        (elapsed === null ? '未完了' : elapsed + ' ms'),
    );
    assert.ok(delivered >= 1 && elapsed !== null);
  }
  await current.waitFor({ timeout: 5000 });
  if (hold && !beforePost) {
    t.diagnostic('旧GET保留中の同期 ' + (Date.now() - start) + ' ms');
    await route.fulfill({ response }).catch(() => {});
  }
  assert.equal(await page.locator('#app-project').inputValue(), 'b');
  assert.equal(await page.locator('#results').textContent(), '');
  assert.equal(await page.locator('#checks').textContent(), '');
  assert.match(await page.locator('#spec').textContent(), /仕様b/);
}

for (const delay of [
  '定期GET全件遅延',
  '手動再照合後の旧応答',
  '確認期限超過',
  '連続入力',
  '定期GET保留',
  '事前GET保留',
  '再照合POST',
  '最終確認GET',
  '通知なし切替',
  '題名取得後の切替',
  '資料改題',
  '案件改名',
]) {
  test(
    delay + 'で応答が遅れても現在の対象と題名だけを表示する',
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
          const spec = { id: 'SPEC-s', title: '仕様' + id, specIds: ['SPEC-s'], sourceIds: [] };
          const design = {
            id: 'DESIGN-d',
            title: '設計' + id,
            specIds: [spec.id],
            sourceIds: [spec.id],
          };
          db.projects.push({
            id,
            name: '案件' + id,
            directory,
            defaults: {},
            language: '',
            framework: '',
            records: [spec, design],
            links: [],
            documents: [
              { ...spec, type: 'SPEC', content: '条件' + id },
              {
                ...design,
                type: 'DESIGN',
                content: '処理' + id,
              },
            ],
          });
        }
      });
      const { url, request } = await launch(t, repo);
      async function directPost(path, body) {
        const res = await request(path, {
          method: 'POST',
          headers: { Origin: url.origin, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 200);
      }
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
        if (['定期GET全件遅延', '手動再照合後の旧応答', '確認期限超過'].includes(delay)) {
          await checkSlowPolling(t, page, directPost, delay);
          return;
        }
        if (['連続入力', '定期GET保留', '事前GET保留'].includes(delay)) {
          await checkSilentSwitch(t, page, directPost, delay);
          return;
        }
        const held = Promise.withResolvers();
        let posted = false;
        let readTitles = false;
        await page.route('**/api/*', (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === '/api/consistency') posted = true;
          if (posted && path === '/api/design') readTitles = true;
          if (delay === '題名取得後の切替' && !readTitles) return route.continue();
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
        if (delay === '資料改題') {
          for (const [id, title] of [
            ['SPEC-s', '新仕様'],
            ['DESIGN-d', '新設計'],
          ]) {
            await directPost('/api/design', { action: 'update', projectId: 'a', id, title });
          }
          await route.fulfill({ response });
          await page.locator('#results .different').waitFor();
          assert.match(await page.locator('#results').innerText(), /新設計/);
          assert.match(await page.locator('#spec').innerText(), /新仕様/);
          assert.match(await page.locator('#related').innerText(), /新設計/);
          assert.doesNotMatch(await page.locator('main').textContent(), /設計a|仕様a/);
          return;
        }
        if (delay === '案件改名') {
          await directPost('/api/projects', { action: 'update', id: 'a', name: '改名後' });
          await route.fulfill({ response });
          await page
            .locator('#project')
            .getByText(/改名後/)
            .waitFor();
          assert.match(await page.locator('#app-project option:checked').textContent(), /改名後/);
          assert.equal(await page.locator('#results').textContent(), '');
          return;
        }
        const silent = delay === '通知なし切替' || delay === '題名取得後の切替';
        if (silent) {
          await directPost('/api/projects', { action: 'switch', id: 'b' });
          await route.fulfill({ response });
        } else {
          await other.bringToFront();
          await other.locator('#app-project').selectOption('b');
          await other.locator('#project').getByText(/案件b/).waitFor();
          // 切替通知による再読み込みで既に破棄された通信は再送しない。
          await route.fulfill({ response }).catch(() => {});
          await page.bringToFront();
        }
        await page.locator('#project').getByText(/案件b/).waitFor();
        await page.unroute('**/api/*');
        assert.equal(await page.locator('#app-project').inputValue(), 'b');
        assert.match(await page.locator('#spec').innerText(), /仕様b/);
        assert.equal(await page.locator('#results').textContent(), '');
        assert.equal(await page.locator('#checks').textContent(), '');
        await page.locator('#extract').click();
        await page.locator('#compare').click();
        await page.locator('.different').waitFor();
        assert.match(await page.locator('#results').innerText(), /処理b/);
        assert.doesNotMatch(await page.locator('main').innerText(), /案件a|仕様a|処理a/);
        if (silent) return;
        // サーバーで切替が完了した後、画面には応答が届かない場合。
        const pending = Promise.withResolvers();
        await page.route('**/api/projects', (post) => {
          if (post.request().method() === 'POST') pending.resolve(post);
          else return post.continue();
        });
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
        await page.unroute('**/api/projects');
        await page.locator('#project').getByText(/案件a/).waitFor();
        assert.equal(await page.locator('#app-project').inputValue(), 'a');
        assert.match(await page.locator('#spec').innerText(), /仕様a/);
        assert.equal(await page.locator('#checks').textContent(), '');
        // 切替とその後の作業対象取得の両方が失敗した場合。
        let switching = false;
        await page.route('**/api/projects', (request) => {
          if (request.request().method() === 'POST') switching = true;
          return switching ? request.abort() : request.continue();
        });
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
