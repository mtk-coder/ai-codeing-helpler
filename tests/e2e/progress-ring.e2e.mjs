import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage, taskRecords } from '../helpers/review-browser.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';

const fonts = ['', 'Meiryo', 'Yu Gothic', 'MS PGothic', 'BIZ UDPGothic', 'Noto Sans JP'];

// 円の内側の半径は描画した画素から求め、文字の矩形の四隅までの最大距離と比べる。
function measure(ring) {
  const { document, getComputedStyle } = globalThis;
  const canvas = ring.querySelector('canvas');
  const strong = ring.querySelector('strong');
  const box = canvas.getBoundingClientRect();
  const center = canvas.width / 2;
  const { data } = canvas
    .getContext('2d')
    .getImageData(0, Math.floor(canvas.height / 2), canvas.width, 1);
  let edge = center;
  while (edge < canvas.width && !data[edge * 4 + 3]) edge++;
  const range = document.createRange();
  range.selectNodeContents(strong);
  const corners = [...range.getClientRects()].flatMap((r) =>
    [r.left, r.right].flatMap((x) =>
      [r.top, r.bottom].map((y) =>
        Math.hypot(x - box.left - box.width / 2, y - box.top - box.height / 2),
      ),
    ),
  );
  return {
    drawn: edge > center && edge < canvas.width && corners.length > 0,
    gap: ((edge - center) * box.width) / canvas.width - Math.max(...corners),
    size: parseFloat(getComputedStyle(strong).fontSize),
    unit: parseFloat(getComputedStyle(strong.querySelector('small')).fontSize),
  };
}

test('完了率の文字は、値・画面幅・文字の大きさ・フォントによらず円の内側に収まる', async (t) => {
  const { repo, registry, launch } = reviewWorkspace(t);
  const save = (done) =>
    updateProjects(registry, (db) => {
      const tasks = Array.from({ length: 100 }, (_, i) => ({
        id: 'TASK-' + i,
        title: '合成タスク' + i,
        status: i < done ? 'done' : 'pending',
        stepId: null,
        planId: 'PLAN-1',
        dependsOn: [],
        specIds: [],
      }));
      db.activeProjectId = 'PROJECT-a';
      db.projects = [
        { id: 'PROJECT-a', name: '合成の案件', directory: repo, ...taskRecords(tasks) },
      ];
    });
  save(0);
  const { url } = await launch();
  const normal = await reviewPage(t);
  // ブラウザの 200% 拡大は、CSS 上の画面幅が半分、画素密度が2倍になる。
  const zoomed = await normal.context().browser().newPage({ deviceScaleFactor: 2 });
  const views = [
    [normal, [320, 620, 621, 768, 960, 961, 1366, 1920]],
    [zoomed, [320, 683, 960]],
  ];
  for (const value of [0, 5, 50, 99, 100]) {
    save(value);
    for (const [page, widths] of views) {
      page.setDefaultTimeout(10000);
      // ハッシュだけの違いでは再読込されないため、別の文書を挟む。
      await page.goto('about:blank');
      await page.goto(url.href);
      const ring = page.getByRole('progressbar', { name: 'タスク完了率' });
      await ring.waitFor();
      assert.equal(await ring.getAttribute('aria-valuenow'), String(value));
      assert.equal(await ring.locator('strong').textContent(), value + '%');
      for (const colorScheme of ['dark', 'light']) {
        await page.emulateMedia({ colorScheme });
        for (const width of widths) {
          await page.setViewportSize({ width, height: 900 });
          for (const font of fonts)
            for (const scale of [1, 2]) {
              await page.evaluate(
                ([font, scale]) => {
                  const { document, getComputedStyle } = globalThis;
                  const main = document.querySelector('main.home');
                  main.style.fontFamily = font && `"${font}"`;
                  // 文字だけの拡大。画面幅は変えずに基準の文字を2倍にする。
                  main.style.fontSize = '';
                  if (scale > 1)
                    main.style.fontSize =
                      parseFloat(getComputedStyle(main).fontSize) * scale + 'px';
                },
                [font, scale],
              );
              const result = await ring.evaluate(measure);
              assert.ok(result.drawn);
              assert.ok(result.gap >= 1);
              assert.ok(result.size >= 20 && result.unit >= 14);
            }
        }
      }
    }
  }
});
