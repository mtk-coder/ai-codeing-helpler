import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { reviewWorkspace, reviewPage, taskRecords } from '../helpers/review-browser.mjs';
import { git, patch } from '../helpers/review.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const projectId = 'PROJECT-1';
const taskId = 'TASK-1';

// 合成の案件に、仕様書・設計書・変更案・確認記録・検査結果をそろえる。
async function prepare(t) {
  const from = Array.from({ length: 24 }, (_, i) => i + '\n').join('');
  const to = 'new\n' + from.replace('23\n', 'end\n');
  const { repo, aux, registry: c, launch } = reviewWorkspace(t, 'note.txt', from);
  const diff = readFileSync(patch(aux, repo, from, to), 'utf8');
  const specs = ['SPEC-1'];
  const plan = { id: 'PLAN-1', title: '計画', specIds: specs, sourceIds: specs, steps: [] };
  const task = {
    id: taskId,
    title: '保存の変更',
    status: 'pending',
    dependsOn: [],
    stepId: null,
    planId: plan.id,
    specIds: specs,
  };
  const docs = [
    {
      id: 'SPEC-1',
      type: 'SPEC',
      title: '保存の仕様',
      content: '保存する',
      sourceIds: [],
      specIds: specs,
    },
    {
      id: 'DESIGN-1',
      type: 'DESIGN',
      title: '保存の設計',
      content: '保存の手順',
      sourceIds: specs,
      specIds: specs,
    },
  ];
  const tables = ['implementation', 'review'].map((purpose, i) => ({
    id: 'CHECKLIST-' + i,
    purpose,
    title: '観点表' + i,
    items: [{ id: 'ITEM-' + i, text: '範囲が正しいか' }],
  }));
  const project = {
    id: projectId,
    name: '合成案件',
    directory: repo,
    ...taskRecords([task], [plan]),
    documents: docs,
    checklists: tables,
    aiRules: {
      rules: [],
      templates: [],
      instructions: [
        {
          id: 'INSTRUCTION-1',
          taskId,
          ai: 'Codex',
          instruction: '保存を変更',
          policy: { allowedPaths: ['note.txt'], deniedPaths: [], maxFiles: 1, maxLines: 4 },
        },
      ],
    },
  };
  project.records.push(
    ...[...docs, ...tables].map(({ id, title, specIds = [] }) => ({ id, title, specIds })),
  );
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
    db.projects.push(project);
  });
  const server = await launch();
  const post = async (path, body) => {
    const response = await server.request(path, { projectId, ...body });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  };
  const ids = { taskId };
  await post('/api/implementation/impact', { ...ids, targets: [{ file: 'note.txt' }] });
  const change = await post('/api/implementation/propose', {
    ...ids,
    patch: diff,
    instructionId: 'INSTRUCTION-1',
    checklistId: 'CHECKLIST-0',
    annotations: ['先頭', '末尾'].map((reason) => ({ reason, itemId: 'ITEM-0' })),
  });
  // 名前を残す前の版で始めた確認記録を1件置く。
  const { targets } = await (await server.request('/api/inspection')).json();
  const targetHash = targets.find((row) => row.id === change.id).hash;
  const select = {
    action: 'select',
    checklistId: 'CHECKLIST-1',
    purpose: 'review',
    targetId: change.id,
    targetHash,
  };
  const old = await post('/api/inspection', select);
  await post('/api/inspection', {
    action: 'record',
    inspectionId: old.id,
    itemId: 'ITEM-1',
    status: 'pass',
    location: 'note.txt',
    reason: '以前の確認',
  });
  const table = await post('/api/security', {
    action: 'create',
    name: '専用の表',
    items: ['permission'],
  });
  await post('/api/security', {
    action: 'inspect',
    tableId: table.id,
    changeId: change.id,
    blocks: [{ path: 'note.txt', startLine: 1, code: 'deleteUser(id);' }],
  });
  updateProjects(c, (db) => void delete db.projects[0].signoffs);
  return { c, repo, server };
}

for (const width of [1280, 360])
  test(
    '幅' + width + 'で表示名を一度設定し、確認・承認・却下の履歴に日時と名前を示す',
    async (t) => {
      const { c, repo, server } = await prepare(t);
      const { url } = server;
      const page = await reviewPage(t, { viewport: { width, height: 800 }, bypassCSP: true });
      page.setDefaultTimeout(15000);
      const $ = (id) => page.locator('#' + id);
      const open = (path) => page.goto(url.origin + path + url.hash);
      const shot = (name) =>
        process.env.SIGNOFF_SHOTS &&
        page.screenshot({
          path: join(process.env.SIGNOFF_SHOTS, 'signoff-' + name + '-' + width + '.png'),
          fullPage: true,
        });
      // 横にはみ出さず、操作した場所の近くの結果が画面に入っている。
      const near = async (locator) => {
        const box = await locator.boundingBox();
        assert.ok(box && box.y + box.height > 0 && box.y < 800, '結果が見えない');
        const wide = await page.evaluate(() => {
          const { scrollWidth, clientWidth } = globalThis.document.documentElement;
          return scrollWidth - clientWidth;
        });
        assert.ok(wide <= 0, '横にはみ出す ' + wide);
      };
      const accessible = async (scope) => {
        await page.evaluate(axe);
        const found = await page.evaluate(
          (selector) => globalThis.axe.run(selector, { runOnly: ['wcag2a', 'wcag2aa'] }),
          scope,
        );
        assert.deepEqual(
          found.violations.map((v) => [v.id, v.nodes[0].html]),
          [],
        );
      };
      const project = () => readProjects(c).projects[0];
      const last = (kind) => project().signoffs.findLast((row) => row.kind === kind);

      // 未設定のまま判定できる。以前の記録の名前は埋めない。
      await open('/inspection?purpose=review&view=history');
      const run = page.locator('#history section').first();
      await run.getByText('確認を始めた日時：日時・名前の記録なし').waitFor();
      await run.getByText('判定した日時：日時・名前の記録なし').waitFor();
      await run.getByText('名前なしで記録します。').waitFor();
      await run.getByLabel('確認結果・理由').fill('確かめ直した');
      const save = run.getByRole('button', { name: '結果を保存', exact: true });
      await save.press('Enter');
      const judged = run.locator('form .signed');
      await judged.filter({ hasText: '名前なし' }).waitFor();
      await near(judged);
      assert.equal(last('inspect').name, null);

      // 入口から設定へ進み、キーボードだけで保存する。
      await run.getByRole('link', { name: '表示名を設定する' }).press('Enter');
      await page.locator('#display-name:enabled').waitFor();
      assert.equal(await $('display-name').inputValue(), '', '名前を自動で入れない');
      await $('display-name').focus();
      await page.keyboard.type('田中 花子');
      await page.keyboard.press('Enter');
      await $('name-status').filter({ hasText: '「田中 花子」と残します' }).waitFor();
      await near($('name-status'));
      assert.equal(readProjects(c).displayName, '田中 花子');
      await accessible('#profile-settings');
      await shot('settings');
      // 入口は画面の一覧が届くまで隠れている。隠れた入口へのキー操作は何も起こさないため、表示を待つ。
      const pages = Promise.withResolvers();
      const hold = async (route) => {
        await pages.promise;
        await route.continue();
      };
      await page.route('**/api/pages', hold);
      await open('/settings?view=menu');
      const entry = page.locator('#app-settings a[data-view=profile]');
      assert.equal(await entry.isVisible(), false);
      pages.resolve();
      await entry.waitFor();
      await page.unroute('**/api/pages', hold);
      await entry.press('Enter');
      await $('current-name').filter({ hasText: '田中 花子' }).waitFor();

      await open('/inspection?purpose=review&view=history');
      await run.getByText('「田中 花子」の名前で記録します').waitFor();
      await run.getByLabel('判定').selectOption('fail');
      await save.press('Enter');
      await judged.filter({ hasText: '名前 田中 花子' }).waitFor();
      await near(judged);
      await run.locator('.judgements summary').press('Enter');
      assert.equal(await run.locator('.judgements li').count(), 2);
      assert.match(
        await run.locator('.judgements').innerText(),
        /田中 花子：不適合[\s\S]*名前なし：適合/,
      );
      await accessible('#history');
      await shot('inspection');

      await open('/design?document=DESIGN-1');
      await $('design-check')
        .getByRole('button', { name: '現在の版で確認済みにする' })
        .press('Enter');
      await $('design-check')
        .getByText('前回の確認')
        .filter({ hasText: '名前 田中 花子' })
        .waitFor();
      await $('design-check').locator('details summary').press('Enter');
      await $('design-check').getByText('名前 田中 花子：保存の仕様').waitFor();
      await near($('design-check').locator('[role=status]'));
      await accessible('#design-check');
      await shot('design');

      await open('/security?view=history');
      await page.getByRole('button', { name: '確認済みにする' }).first().press('Enter');
      await $('confirm-signer').getByText('「田中 花子」の名前で記録します').waitFor();
      await accessible('#confirm-dialog');
      await $('accept-confirm').press('Enter');
      const confirmed = $('results').getByText('確認済みにした日時：').first();
      await confirmed.filter({ hasText: '名前 田中 花子' }).waitFor();
      await shot('security');

      await open('/review?view=blocks');
      const reject = page.getByRole('button', { name: '却下として記録' });
      await reject.press('Enter');
      await $('reject-state').filter({ hasText: '却下として記録済み' }).waitFor();
      await page.waitForFunction(() => globalThis.document.activeElement.id === 'reject-state');
      await near($('reject-state'));
      assert.equal(await reject.count(), 0);
      assert.equal(last('reject').name, '田中 花子');
      assert.equal(git(repo, 'diff', '--cached'), '', '却下では Git を変えない');
      await page.locator('#ai-review input').first().press('Space');
      await page.getByRole('button', { name: '選択分を承認してステージ' }).press('Enter');
      await $('ai-review')
        .getByText('承認・適用済み')
        .filter({ hasText: '名前 田中 花子' })
        .waitFor();
      await $('ai-review').getByText('（以前の内容）').waitFor();
      assert.match(git(repo, 'diff', '--cached'), /\+new/);
      // 部分承認で内容が変わった後は、残りをもう一度却下できる。
      await reject.waitFor();
      await near($('impl-message'));
      await accessible('#ai-review');
      // ビルドした CSS がない従来の画面でも、影響分析の長い行を折り返す。
      await page.evaluate(() =>
        globalThis.document.querySelector('link[href="/dashboard.css"]').remove(),
      );
      await accessible('#ai-review');
      await shot('review');

      // 表示名を変えても、過去の記録は変わらない。
      await server.request('/api/display-name', { displayName: '佐藤' });
      await open('/design?document=DESIGN-1');
      await $('design-check')
        .getByText('前回の確認')
        .filter({ hasText: '名前 田中 花子' })
        .waitFor();
      assert.equal(last('approve').name, '田中 花子');
    },
  );
