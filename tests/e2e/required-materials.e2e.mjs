import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { reviewWorkspace, reviewPage } from '../helpers/review-browser.mjs';
import { readProjects } from '../../app/storage/projects.mjs';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

for (const width of [1280, 360])
  test(
    '幅' + width + 'で必要な資料を並べ、不足を見ながら、判定と基準の版を一緒に残す',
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
      const create = (type, title, content) =>
        save({ action: 'create', type, title, content, sourceIds: [] });
      await create('SPEC', '備品貸出の仕様', '返却期限は7日');
      const design = await create('DESIGN', '貸出画面', '氏名欄');

      const page = await reviewPage(t, { viewport: { width, height: 800 }, bypassCSP: true });
      page.setDefaultTimeout(10000);
      const problems = [];
      page.on('pageerror', (error) => problems.push(String(error)));
      page.on('console', (message) => {
        // 表示後に変わった場面の409は、ブラウザーが通信の失敗として記録する。
        if (message.type() === 'error' && !/status of 409/.test(message.text()))
          problems.push(message.text());
      });
      const shot = (name) =>
        process.env.SCREENSHOT_DIR &&
        page.screenshot({ path: join(process.env.SCREENSHOT_DIR, name + '-' + width + '.png') });
      // 結果が、スクロールしなくても見え、横にはみ出さない。
      const visible = async (locator) => {
        await locator.waitFor();
        const shown = await locator.evaluate((node) => {
          const box = node.getBoundingClientRect();
          const { scrollWidth, clientWidth } = globalThis.document.documentElement;
          return box.top >= 0 && box.bottom <= globalThis.innerHeight && scrollWidth <= clientWidth;
        });
        assert.ok(shown);
      };
      const audit = async (selector) => {
        await page.addScriptTag({ content: axe });
        const found = await page.evaluate(
          async (area) => (await globalThis.axe.run(area)).violations.map((row) => row.id),
          selector,
        );
        assert.deepEqual(found, []);
      };
      const go = (path) => page.goto(url.origin + path + url.hash);
      const project = () => readProjects(registry).projects[0];
      const area = page.locator('#required-materials');
      const press = (name) => area.getByRole('button', { name, exact: true }).press('Enter');

      // 何も並べていない案件では、工程確認に何も出さない。
      await go('/tasks?view=list');
      await page.locator('#workspace').waitFor();
      await page.locator('#check-phase').press('Enter');
      const phase = page.locator('#phase-design');
      await phase.getByText('未判定').waitFor();
      assert.equal(await page.locator('#phase-results').getByText('必要な資料').count(), 0);

      await go('/design?view=baselines');
      // 空でも機能に気づけるよう、説明と追加の操作を見せる。
      await visible(area.getByRole('button', { name: '＋ 必要な資料を足す' }));
      await visible(page.locator('.screen-links').getByText('必要な資料・基準の版'));
      await shot('required-empty');
      await press('＋ 必要な資料を足す');
      await area.locator('[name=phase]').selectOption({ label: '設計' });
      await area.locator('[name=title]').fill('画面設計書');
      await area.locator('[name=document]').selectOption(design.id);
      await shot('required-add');
      await area.locator('[name=title]').press('Enter');
      await visible(area.getByText('「画面設計書」（設計）を足しました。'));
      await page.keyboard.press('Shift+Tab');
      await area.locator('[name=title]').fill('帳票設計書');
      await area.locator('[name=title]').press('Enter');
      await visible(area.getByText('「帳票設計書」（設計）を足しました。'));
      await press('やめる');
      assert.match(await area.locator('summary').innerText(), /2件[^]*不足 1件/);
      await shot('required-list');
      await audit('#baselines');

      // 別の画面が先に直した行は上書きせず、入力を残して続けられる。
      await press('「帳票設計書」を直す');
      await area.locator('[name=title]').fill('帳票の設計書');
      const [, row] = project().requiredMaterials;
      const shown = await (
        await request('/api/baselines?' + new URLSearchParams({ projectId }))
      ).json();
      await post('baselines', {
        ...{ projectId, action: 'require', ...row, title: '一覧表の設計書', phase: 'build' },
        revision: shown.required.rows[1].revision,
      });
      await press('保存');
      await visible(area.getByText(/保存していません。表示した後に、別の画面で/));
      await shot('required-conflict');
      await press('一覧を読み込み直す');
      await visible(area.getByText(/最新の内容にしました。別の画面と食い違う欄/));
      await area.getByText('一覧表の設計書', { exact: true }).waitFor();
      assert.equal(await area.locator('[name=title]').inputValue(), '帳票の設計書');
      // 触っていない工程は最新の値になり、食い違う名前は今の値を示す。
      assert.equal(await area.locator('[name=phase]').inputValue(), 'build');
      await visible(area.getByText(/今の値：名前は「一覧表の設計書」。/));
      await shot('required-reloaded');
      await audit('#baselines');
      await area.locator('[name=phase]').selectOption({ label: '設計' });
      await press('保存');
      await visible(area.getByText('「帳票の設計書」（設計）を保存しました。'));

      // 割り当てた資料を削除すると、工程確認と一覧の両方に不足と示す。
      await save({ action: 'delete', id: design.id });
      await go('/tasks?view=list');
      await page.locator('#workspace').waitFor();
      await page.locator('#check-phase').press('Enter');
      const gate = phase.locator('details', { hasText: '設計　' }).first();
      await gate.locator('summary').press('Enter');
      await gate.getByText(/不足\s必要な資料「画面設計書」：割り当てた資料が削除済み/).waitFor();
      await gate.getByText(/不足\s必要な資料「帳票の設計書」：割り当てなし/).waitFor();
      await shot('gate');
      assert.doesNotMatch(await gate.innerText(), /NEED-/);
      // 一覧を閉じた記録があっても、欄を開いて対象の行へ移る。
      await page.evaluate(() =>
        globalThis.sessionStorage.setItem('ach-folds', '{"design-required-materials":false}'),
      );
      const needs = gate.getByRole('link', { name: '必要な資料を見る' });
      await needs.nth(1).press('Enter');
      const target = area.getByRole('button', { name: '「帳票の設計書」を直す' });
      await visible(target);
      assert.ok(await target.evaluate((node) => node === globalThis.document.activeElement));
      await shot('required-reached');
      await area.getByText(/作り直した資料があれば/).waitFor();
      await page.evaluate(() => globalThis.sessionStorage.removeItem('ach-folds'));
      await go('/tasks?view=list');
      await page.locator('#workspace').waitFor();
      await page.locator('#check-phase').press('Enter');
      await phase.getByText('未判定').waitFor();

      // 足りないままでも判定でき、同時に基準の版を残せる。
      await page.locator('#phase-decide-design').press('Enter');
      const form = page.locator('#phase-form-design');
      const title = form.getByLabel('基準の版の名前');
      assert.equal(await title.isVisible(), false);
      assert.equal(await form.getByText('基準の版の名前').isVisible(), false);
      await form.locator('textarea').fill('帳票は次の版で書く');
      await form.getByLabel('この時点の資料を基準の版として残す').press('Space');
      assert.match(await title.inputValue(), /^設計 \d{4}-\d\d-\d\d$/);
      await title.fill('基本設計の合意');
      await form.locator('.phase-baseline').scrollIntoViewIfNeeded();
      await shot('decide');
      await audit('#phase-gate');
      await create('DESIGN', '後から足した設計', '別の画面で足した');
      await page.locator('#phase-save-design').press('Enter');
      const refused = form.getByText(/^判定も基準の版も残していません。表示した後に/);
      await visible(refused);
      await shot('decide-conflict');
      assert.deepEqual([project().phaseDecisions, project().baselines], [undefined, undefined]);
      await page.getByRole('button', { name: '根拠を確認し直す' }).press('Enter');
      await page.getByText('根拠を確認し直しました。').waitFor();
      assert.equal(await title.inputValue(), '基本設計の合意');
      assert.equal(await form.locator('textarea').inputValue(), '帳票は次の版で書く');
      await page.locator('#phase-save-design').press('Enter');
      await visible(phase.getByText('判定を記録し、基準の版「基本設計の合意」を残しました。'));
      await shot('decided');
      await audit('#phase-gate');
      const { phaseDecisions, baselines } = project();
      assert.deepEqual(
        phaseDecisions.map((item) => item.baselineId),
        baselines.map((item) => item.id),
      );
      assert.equal(baselines.length, 1);

      await phase.getByRole('link', { name: '基準の版を見る' }).first().press('Enter');
      await page.locator('.baseline').getByText('基本設計の合意').waitFor();
      assert.ok(await area.evaluate((node) => node.open), '不足があれば開いておく');
      await shot('baselines');
      await press('「帳票の設計書」を直す');
      await press('一覧から外す');
      await visible(area.getByText(/「帳票の設計書」を一覧から外しました/));
      assert.deepEqual(problems, []);
    },
  );
