import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { reviewWorkspace, reviewPage } from '../helpers/review-browser.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

for (const width of [1280, 360])
  test(
    '幅' + width + 'で固定し、後の変更を見て、本文を消し、解除するまでをキーボードで行う',
    async (t) => {
      const { repo, registry, launch } = reviewWorkspace(t);
      const { url, request } = await launch();
      const post = async (path, data) => {
        const response = await request('/api/' + path, data);
        assert.equal(response.status, 200);
        return response.json();
      };
      const { activeProjectId: projectId } = await post('projects', {
        action: 'create',
        directory: repo,
        name: '合成案件',
      });
      const save = (body) => post('design', { projectId, ...body });
      const create = (type, title, content, sourceIds = []) =>
        save({ action: 'create', type, title, content, sourceIds });
      const spec = await create('SPEC', '備品貸出の仕様', '返却期限は7日\n延滞は翌日に通知');
      const design = await create('DESIGN', '貸出画面', '氏名欄\n期限欄', [spec.id]);
      const gone = await create('DESIGN', '帳票', '合成の秘密の値');

      const page = await reviewPage(t, { viewport: { width, height: 800 }, bypassCSP: true });
      page.setDefaultTimeout(10000);
      const problems = [];
      page.on('pageerror', () => problems.push('例外'));
      page.on('console', (message) => {
        // 表示後に変わった場面の409は、ブラウザーが通信の失敗として記録する。
        if (message.type() === 'error' && !/status of 409/.test(message.text()))
          problems.push('記録');
      });
      const shot = (name) =>
        process.env.BASELINES_SHOTS &&
        page.screenshot({ path: join(process.env.BASELINES_SHOTS, name + '-' + width + '.png') });
      // 焦点のある結果が、スクロールしなくても見え、横にはみ出さない。
      const visible = async () => {
        const shown = await page.evaluate(() => {
          const box = globalThis.document.activeElement.getBoundingClientRect();
          const { scrollWidth, clientWidth } = globalThis.document.documentElement;
          return box.height > 0 && box.top >= 0 && box.top < 780 && scrollWidth <= clientWidth;
        });
        assert.ok(shown);
      };
      const audit = async () => {
        await page.addScriptTag({ content: axe });
        const found = await page.evaluate(
          async () => (await globalThis.axe.run('#baselines')).violations.length,
        );
        assert.equal(found, 0);
      };
      const go = (path) => page.goto(url.origin + path + url.hash);
      const area = page.locator('#baselines');
      const press = (name, exact = true) =>
        area.getByRole('button', { name, exact }).first().press('Enter');

      await go('/design?view=documents');
      await page
        .locator('.screen-links')
        .getByRole('link', { name: '必要な資料・基準の版' })
        .press('Enter');
      await area.getByText('基準の版はまだありません。').waitFor();
      assert.equal(await page.locator('#editor').isVisible(), false);
      await shot('empty');
      await press('＋ 今の資料で基準の版を作る');
      await area.locator('form input').first().fill('要件定義');
      await shot('create');
      await audit();

      // 表示した後に別の画面で資料が変われば固定せず、読み込み直すと入力を残して続けられる。
      await save({ action: 'update', id: design.id, content: '氏名欄\n期限欄\n備考欄' });
      await press('固定する');
      await area.getByText(/保存していません。表示した後に資料/).waitFor();
      await visible();
      await shot('conflict');
      assert.equal(readProjects(registry).projects[0].baselines, undefined);
      await press('一覧を読み込み直す');
      await area.getByText('一覧を最新の内容にしました。').waitFor();
      await visible();
      assert.equal(await area.locator('form input').first().inputValue(), '要件定義');
      await press('固定する');
      await area.getByText(/今の資料を固定しました/).waitFor();
      await visible();
      assert.match(await area.locator('.baseline > summary').innerText(), /要件定義[^]*変更なし/);

      // 固定した後も、いつもの画面で資料を直して保存できる。
      await go('/design?view=documents&document=' + design.id);
      await page.locator('#content').fill('氏名欄\n期限は14日');
      await page.locator('#save').press('Enter');
      await page.locator('#status', { hasText: '保存しました。' }).waitFor();
      await save({ action: 'delete', id: gone.id });
      await create('DESIGN', '通知', '後から足した設計');

      await go('/design?view=baselines');
      const note = area.locator('.baseline > summary .fold-note');
      await note.waitFor();
      assert.equal(await note.innerText(), '変更あり 1件・削除済み 1件・基準の後に追加 1件');
      await press('設計書「貸出画面」の差を見る');
      await area.getByText('旧 3行　備考欄').waitFor();
      await area.getByText('新 2行　期限は14日').waitFor();
      await visible();
      await shot('compare');
      await audit();
      await press('設計書「帳票」の固定した本文を見る');
      await area.getByText('合成の秘密の値').waitFor();
      await press('設計書「帳票」の固定した本文を消す');
      await area.getByText('「要件定義」で固定した本文です').waitFor();
      await visible();
      await shot('erase');
      await press('本文を消す');
      await area.getByText('固定した本文を消しました').waitFor();
      await visible();

      // 過去の版から消すときも、基準の版に使ったことを示す。
      await go('/design?view=documents&document=' + design.id);
      const past = page.locator('#versions');
      await past.locator('summary', { hasText: '過去の版' }).press('Enter');
      await past.getByRole('button', { name: '第2版の本文を消す' }).press('Enter');
      await past.getByText('基準の版に使った版です。消すと').waitFor();
      await shot('versions-question');
      await past.getByRole('button', { name: '本文を消す', exact: true }).press('Enter');
      await past.getByText('第2版の本文を消しました。').waitFor();
      await go('/design?view=baselines');
      await press('設計書「貸出画面」の差を見る');
      await area.getByText('利用者が本文を消しました').waitFor();
      await visible();
      await shot('erased');
      await area.locator('summary', { hasText: '変更なし' }).last().press('Enter');
      await press('仕様書「備品貸出の仕様」の固定した本文を見る');
      await area.getByText('延滞は翌日に通知').waitFor();

      await press('「要件定義」を解除');
      await area.locator('textarea').fill('作り直すため');
      // 別の操作と読み込み直しの後も、書きかけの理由が残る。
      await press('一覧を読み込み直す');
      await area.getByText('一覧を最新の内容にしました。').waitFor();
      await press('＋ 今の資料で基準の版を作る');
      assert.equal(await area.locator('textarea').inputValue(), '作り直すため');
      await area.getByRole('button', { name: 'やめる', exact: true }).first().press('Enter');
      await area.locator('textarea').focus();
      await shot('release');
      await press('解除する');
      await area.getByText('解除しました。').waitFor();
      await visible();
      await shot('released');
      await audit();
      assert.match(await area.locator('.baseline > summary').innerText(), /解除済み/);
      await press('＋ 今の資料で基準の版を作る');
      await press('固定する');
      await area.getByText('比較の相手').waitFor();
      assert.equal(await area.locator('.baseline').count(), 2);

      // 一部が壊れた記録は、開かなくても一覧の上で分かる。
      updateProjects(registry, (db) => {
        db.projects[0].baselines[1].items.pop();
      });
      await page.reload();
      const notice = area.getByText(
        /基準の版の記録のうち1件は、どの資料の版を使ったかを読めません/,
      );
      await notice.waitFor();
      assert.ok((await notice.boundingBox()).y < 700);
      await area.getByText('固定したか分からない 1件').waitFor();
      await shot('damaged');
      await audit();
      await area.locator('summary', { hasText: '変更なし' }).last().press('Enter');
      await press('非機能要件の固定した本文を見る');
      await press('非機能要件の固定した本文を消す');
      await area.getByText(/今の入力は、この本文と同じです/).waitFor();
      await visible();
      await shot('erase-nonfunctional');
      await audit();
      await press('本文を消す');
      await area.getByText('固定した本文を消しました').waitFor();
      await visible();
      assert.equal(problems.length, 0);
    },
  );
