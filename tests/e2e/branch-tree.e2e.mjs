import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { browserTest } from '../helpers/browser-test.mjs';
import { setup, git } from '../helpers/review.mjs';
import { change } from '../../app/services/projects/registry.mjs';
import { server } from '../../app/server/web.mjs';
import { openRegistry, readProjects, updateProjects } from '../../app/storage/projects.mjs';

const long = 'feat/' + 'very-long-branch-name-'.repeat(6) + 'end';

function committer(repo) {
  const run = (...args) =>
    git(repo, '-c', 'user.name=test', '-c', 'user.email=test@example.test', ...args);
  return { run, commit: (subject) => run('commit', '--allow-empty', '-qm', subject) };
}

async function open(t, c) {
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.split('Dashboard: ')[1]);
  });
  const srv = server(c, 0);
  t.after(() => srv.close());
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1340, height: 1000 } });
  page.setDefaultTimeout(15000);
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === base.origin ? route.continue() : route.abort(),
  );
  const area = page.locator('#branches');
  return {
    page,
    area,
    go: () => page.goto(base.origin + '/tasks?view=branches' + base.hash),
    rows: area.locator('.branch-tree').first().locator('.branch-row:visible'),
    name: (text) => area.getByRole('button', { name: text, exact: true }),
  };
}

browserTest(
  '名前だけのツリーをキーボードで開閉し、長い名前と多数のブランチも崩さない',
  async (t) => {
    const { repo, aux } = setup(t);
    const { run, commit } = committer(repo);
    run('branch', '-M', 'main');
    run('switch', '-qc', 'feat/form');
    commit('入力欄を追加');
    run('switch', '-qc', 'feat/form-error');
    commit('エラー文を表示');
    commit('エラー時の入力を保持');
    run('switch', '-qc', long, 'main');
    for (let i = 1; i <= 23; i++) commit('一覧の改善 ' + i);
    run('switch', '-q', 'main');
    commit('必須項目を定義');
    run('branch', 'docs/guide');
    run('switch', '-q', '--orphan', 'pages');
    commit('公開ページ');
    run('switch', '-q', 'feat/form-error');
    run('update-ref', 'refs/remotes/origin/main', 'main');
    const c = openRegistry(null, aux);
    updateProjects(c, (db) => change(db, { action: 'create', directory: repo, name: '申請管理' }));
    const { page, area, go, rows, name } = await open(t, c);
    await go();
    await rows.first().waitFor();
    assert.deepEqual(await rows.allTextContents(), [
      'main',
      '├─docs/guide',
      '├─feat/form',
      '│└─* feat/form-error',
      '└─' + long,
      'pages',
    ]);
    const shot = async (file) => {
      if (process.env.ACH_BRANCH_IMAGES)
        await area.screenshot({ path: join(process.env.ACH_BRANCH_IMAGES, file + '.png') });
    };
    await shot('tree-closed-1340');

    // 罫線と印は読み上げず、階層・現在・開閉の状態を役割で伝える。
    const tree = area.getByRole('list', { name: 'ローカルのブランチ' });
    assert.equal(
      await tree.ariaSnapshot(),
      [
        '- list "ローカルのブランチ":',
        '  - listitem:',
        '    - button "main"',
        '    - list:',
        '      - listitem:',
        '        - button "docs/guide"',
        '      - listitem:',
        '        - button "feat/form"',
        '        - list:',
        '          - listitem:',
        '            - button "feat/form-error"',
        '      - listitem:',
        '        - button "' + long + '"',
        '  - listitem:',
        '    - button "pages"',
      ].join('\n'),
    );
    assert.equal(await area.locator('[aria-current=true]').textContent(), '* feat/form-error');

    const form = name('feat/form');
    await name('docs/guide').focus();
    await page.keyboard.press('Tab');
    assert.ok(await form.evaluate((node) => node === node.ownerDocument.activeElement));
    assert.equal(await form.getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('Enter');
    assert.equal(await form.getAttribute('aria-expanded'), 'true');
    const commits = area.locator('.branch-commits:visible li');
    assert.equal(await commits.count(), 1);
    assert.match(await commits.textContent(), /^[a-f0-9]{7} 入力欄を追加 \d{4}\//);
    await page.keyboard.press('Space');
    assert.equal(await form.getAttribute('aria-expanded'), 'false');
    assert.equal(await commits.count(), 0);

    await name('feat/form-error').click();
    assert.equal(await commits.count(), 2);
    await name('docs/guide').click();
    await area.getByText('分かれた後のコミットはありません。').waitFor();
    await shot('tree-open-1340');

    // 再読込しても開いた欄を保つ。
    await area.locator('#branch-local').click();
    await area.locator('#branch-local:enabled').waitFor();
    assert.equal(await name('feat/form-error').getAttribute('aria-expanded'), 'true');
    await name(long).click();
    await area.getByRole('button', { name: '続きの 3 件を表示' }).press('Enter');
    assert.equal(await commits.count(), 25);
    await name('pages').click();
    await area.getByText('main と共通の履歴がないブランチです。', { exact: false }).waitFor();

    for (const colorScheme of ['dark', 'light'])
      for (const width of [1340, 360, 320]) {
        await page.emulateMedia({ colorScheme });
        await page.setViewportSize({ width, height: 1000 });
        const layout = await area.evaluate((node) => {
          const { documentElement } = node.ownerDocument;
          const luminance = (color) => {
            const [r, g, b] = color.match(/[\d.]+/g).map((v) => {
              const x = v / 255;
              return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const style = (n) => globalThis.getComputedStyle(n);
          const back = luminance(style(node.querySelector('.branch-tree')).backgroundColor);
          const texts = node.querySelectorAll(
            '.branch-name, .branch-rail, .branch-commits li, .branch-commits code, .branch-commits time',
          );
          return {
            page: documentElement.scrollWidth <= globalThis.innerWidth,
            tree: [...node.querySelectorAll('.branch-tree')].every(
              (n) => n.scrollWidth <= n.clientWidth,
            ),
            contrast: [...texts].every((n) => {
              const fore = luminance(style(n).color);
              return (Math.max(fore, back) + 0.05) / (Math.min(fore, back) + 0.05) >= 4.5;
            }),
          };
        });
        assert.deepEqual(layout, { page: true, tree: true, contrast: true });
        if (colorScheme === 'dark') await shot('tree-open-' + width + '-all');
      }
    await page.reload();
    await rows.first().waitFor();
    assert.equal(await rows.count(), 6);
    await shot('tree-closed-320');

    for (let i = 0; i < 120; i++) run('branch', 'topic/' + String(i).padStart(3, '0'), 'feat/form');
    await area.locator('#branch-local').click();
    await name('topic/119').waitFor();
    assert.equal(await rows.count(), 126);
    // 同じコミットを指すブランチが増えたため、その先の分岐元は1本に決められない。
    const child = name('feat/form-error');
    await child.click();
    await area
      .getByText(/のいずれかから分かれていますが、同じコミットを指すため決められません/)
      .waitFor();
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
  },
);

browserTest('案件の切り替えと遅れた応答で、別案件のブランチとコミットを混ぜない', async (t) => {
  const first = setup(t);
  const second = setup(t);
  for (const [{ repo }, label] of [
    [first, 'alpha'],
    [second, 'beta'],
  ]) {
    const { run, commit } = committer(repo);
    run('branch', '-M', 'main');
    run('switch', '-qc', 'feat/' + label);
    commit(label + ' の変更');
  }
  const c = openRegistry(null, first.aux);
  updateProjects(c, (db) => {
    change(db, { action: 'create', directory: first.repo, name: '案件A' });
    change(db, { action: 'create', directory: second.repo, name: '案件B' });
    db.activeProjectId = db.projects[0].id;
  });
  const [a, b] = readProjects(c).projects.map((p) => p.id);
  const { page, area, go, rows, name } = await open(t, c);
  await go();
  await name('feat/alpha').click();
  await area.getByText('alpha の変更').waitFor();

  // 案件Aの再読込の応答を止めたまま案件Bへ切り替え、Bの表示後に届かせる。
  const held = Promise.withResolvers();
  const arrived = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  await page.route('**/api/tasks/branches', async (route) => {
    const body = route.request().postDataJSON();
    if (body.action !== 'localOpen' || body.projectId !== a) return route.continue();
    const response = await route.fetch();
    arrived.resolve();
    await held.promise;
    await route.fulfill({ response }).catch(() => {});
    delivered.resolve();
  });
  await area.locator('#branch-local').click();
  await arrived.promise;
  await page.locator('#app-project').selectOption(b);
  await name('feat/beta').waitFor();
  held.resolve();
  await delivered.promise;
  await area.locator('#branch-local:enabled').waitFor();
  assert.deepEqual(await rows.allTextContents(), ['main', '└─* feat/beta']);
  assert.equal(await area.locator('.branch-name[aria-expanded=true]').count(), 0);
  await name('feat/beta').click();
  await area.getByText('beta の変更').waitFor();
  assert.equal(await area.getByText('alpha').count(), 0);
});

browserTest('浅い履歴では誤った親子を示さず、理由と起点の確かさを伝える', async (t) => {
  const { repo, aux } = setup(t);
  const { run } = committer(repo);
  // main の5件目で止まった release、9件目から分けた feat、100件より先へ進んだ main。
  const rows = [];
  const add = (branch, mark, parent, subject) =>
    rows.push(
      'commit refs/heads/' + branch,
      'mark :' + mark,
      'committer Test <test@example.test> ' + (1700000000 + mark * 60) + ' +0000',
      'data ' + Buffer.byteLength(subject),
      subject,
      ...(parent ? ['from :' + parent] : []),
      '',
    );
  for (let i = 1; i <= 9; i++) add('develop', i, i - 1, '更新 ' + i);
  add('feat/form', 10, 9, '入力欄 \u202e を追加');
  for (let i = 11; i <= 121; i++) add('develop', i, i === 11 ? 9 : i - 1, '更新 ' + i);
  add('feat/recent', 122, 121, '最近の変更');
  rows.push(
    'reset refs/heads/release/1.0',
    'from :5',
    '',
    'reset refs/heads/main',
    'from :121',
    '',
  );
  execFileSync('git', ['-C', repo, 'fast-import', '--quiet', '--force'], {
    input: rows.join('\n') + 'done\n',
  });
  run('symbolic-ref', 'HEAD', 'refs/heads/develop');
  const work = join(aux, 'work');
  const url = pathToFileURL(repo).href;
  git(aux, 'clone', '-q', '--depth', '100', '--no-single-branch', url, work);
  git(work, 'switch', '-qc', 'main', 'origin/main');
  git(work, 'branch', '-qD', 'develop');
  for (const name of ['feat/form', 'feat/recent', 'release/1.0'])
    git(work, 'branch', '-q', name, 'origin/' + name);
  const c = openRegistry(null, aux);
  updateProjects(c, (db) => change(db, { action: 'create', directory: work, name: '申請管理' }));
  const { page, area, go, rows: names, name } = await open(t, c);
  await go();
  await names.first().waitFor();
  assert.deepEqual(await names.allTextContents(), [
    '* main',
    '└─feat/recent',
    'feat/form',
    'release/1.0',
  ]);
  await area.getByText('履歴の一部だけを読み取りました。', { exact: false }).waitFor();
  await area.getByText('既定のブランチ develop が見つからないため、main を起点').waitFor();
  await name('feat/form').click();
  await area
    .getByText('ほかのブランチのコミットを含む場合があります。', { exact: false })
    .waitFor();
  assert.equal(await area.getByText('分かれた後のコミット', { exact: false }).count(), 1);
  // 件名の制御文字が日時の並びに及ばない。
  const row = area.locator('.branch-commits:visible li').first();
  const order = await row.evaluate((node) => {
    const time = node.querySelector('time').firstChild;
    const left = [...time.data].map((_, i) => {
      const range = node.ownerDocument.createRange();
      range.setStart(time, i);
      range.setEnd(time, i + 1);
      return range.getBoundingClientRect().left;
    });
    return left.every((x, i) => !i || x > left[i - 1]);
  });
  assert.equal(order, true);
  if (process.env.ACH_BRANCH_IMAGES)
    await area.screenshot({ path: join(process.env.ACH_BRANCH_IMAGES, 'tree-partial-1340.png') });
  await page.setViewportSize({ width: 320, height: 1000 });
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
});
