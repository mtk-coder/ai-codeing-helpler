import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { server } from '../../app/server/web.mjs';
import { handle } from '../../app/server/projects.mjs';
import { context } from '../../app/integrations/git.mjs';
import { readProjects } from '../../app/storage/projects.mjs';
import { setup, launch } from '../helpers/review.mjs';

test('選択・取消・失敗・復帰・切替で登録候補だけを更新する', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const sub = join(c.root, '日本語 空白');
  mkdirSync(sub);
  let url;
  const log = t.mock.method(console, 'log', (line) => {
    url = new URL(line.split('Dashboard: ')[1]);
  });
  let pick = () => null;
  let calls = 0;
  const routes = new Map([
    [
      'projects',
      (args) =>
        handle(args, () => {
          calls++;
          return pick();
        }),
    ],
  ]);
  const srv = server(c, 0, routes);
  t.after(() => srv.close());
  await once(srv, 'listening');
  log.mock.restore();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(url.origin + '/projects' + url.hash);
  const directory = page.getByLabel('ディレクトリの絶対パス');
  const choose = () => page.getByRole('button', { name: 'フォルダを選択' }).click();
  await directory.fill('手入力');
  await page.locator('#pick').evaluate((button) => button.click());
  await choose();
  await page.getByText(/選択をキャンセル/).waitFor();
  assert.equal(calls, 1);
  assert.equal(await directory.inputValue(), '手入力');
  pick = () => {
    throw new Error('private');
  };
  await choose();
  await page.getByText(/選択できません/).waitFor();
  assert.equal(await directory.inputValue(), '手入力');
  assert.ok(!(await page.locator('body').textContent()).includes('private'));
  pick = () => aux;
  await choose();
  await page.getByText(/非 Git/).waitFor();
  assert.equal(await directory.inputValue(), realpathSync(aux));
  await directory.fill('編集');
  assert.equal(await page.locator('#folder').textContent(), '');
  const delayed = Promise.withResolvers();
  pick = () => delayed.promise;
  await choose();
  await page.getByText(/Windows で/).waitFor();
  await page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
  delayed.resolve(sub);
  await page.getByText(/実装支援を使う場合/).waitFor();
  assert.equal(await directory.inputValue(), sub);
  assert.ok((await page.locator('#folder').textContent()).includes('Git ルート ' + c.root));
  assert.equal(existsSync(join(c.dir, 'projects.json')), false);
  assert.equal(readProjects(c).activeProjectId, null);
  await page.getByLabel('プロジェクト名').fill('候補');
  await page.locator('#save').click();
  await page.getByText('登録しました。').waitFor();
  assert.equal(readProjects(c).projects[0].directory, sub);
  await page.locator('#add').click();
  await page.getByLabel('プロジェクト名').fill('別');
  await directory.fill(aux);
  await page.locator('#save').click();
  await page.getByText('登録しました。').waitFor();
  const late = Promise.withResolvers();
  const started = Promise.withResolvers();
  pick = () => {
    started.resolve();
    return late.promise;
  };
  await choose();
  await started.promise;
  await page.locator('#app-project').selectOption({ index: 0 });
  await page.locator('#identity').getByText(readProjects(c).projects[0].id).waitFor();
  late.resolve(aux);
  assert.equal(await directory.inputValue(), sub);
  assert.equal(await page.locator('#folder').textContent(), '');
});

test('プロジェクト画面で登録・編集・切替・解除する', async (t) => {
  const { repo, aux, file } = setup(t);
  const { url } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(url.origin + '/projects' + url.hash);
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  async function add(name, path) {
    await page.getByLabel('プロジェクト名').fill(name);
    await page.getByLabel('ディレクトリの絶対パス').fill(path);
    await click('登録して切替');
    await page.getByRole('button', { name, exact: true }).waitFor();
  }
  await add('一つ目', repo);
  await page.getByLabel('言語').fill('JS');
  await click('変更を保存');
  await page.getByText('保存しました。', { exact: true }).waitFor();
  await click('＋ 新規登録');
  await add('二つ目', aux);
  await click('一つ目');
  await page.getByText('切り替えました。', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('言語').inputValue(), 'JS');
  page.once('dialog', (dialog) => dialog.accept());
  await click('登録解除');
  await page.getByText('登録を解除しました。', { exact: true }).waitFor();
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
});

test('4060バイトの既存登録を差分だけで編集し、送信前にUTF-8上限を検証する', async (t) => {
  const { repo } = setup(t);
  const { url, request } = await launch(t, repo);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const bodies = [];
  page.on('request', (req) => {
    if (req.method() === 'POST') bodies.push(req.postData());
  });
  await page.goto(url.origin + '/projects' + url.hash);
  const save = () => page.locator('#save').click();
  const data = {
    name: '旧',
    directory: repo,
    language: 'JS',
    framework: '',
    defaults: { rules: ['あ'.repeat(1200)] },
    action: 'create',
  };
  data.defaults.rules[0] += 'x'.repeat(4060 - Buffer.byteLength(JSON.stringify(data)));
  for (const key of ['name', 'directory', 'language'])
    await page.locator('[name=' + key + ']').fill(data[key]);
  await page.locator('textarea').fill(JSON.stringify(data.defaults));
  await save();
  await page.getByText('登録しました。', { exact: true }).waitFor();
  const id = await page.locator('#identity').textContent();
  assert.equal(Buffer.byteLength(bodies[0]), 4060);
  assert.equal(Buffer.byteLength(JSON.stringify({ ...data, action: 'update', id })), 4112);
  await page.getByLabel('プロジェクト名').fill('新');
  await save();
  await page.getByText('保存しました。', { exact: true }).waitFor();
  assert.deepEqual(JSON.parse(bodies[1]), { action: 'update', id, name: '新' });
  const size = Buffer.byteLength(JSON.stringify({ action: 'update', id, framework: 'あ' }));
  const value = 'あ' + 'x'.repeat(4096 - size);
  await page.getByLabel('フレームワーク').fill(value + 'x');
  await save();
  await page.getByText(/4096バイト/).waitFor();
  assert.equal(bodies.length, 2);
  await page.getByLabel('フレームワーク').fill(value);
  await save();
  await page.getByText('保存しました。', { exact: true }).waitFor();
  assert.equal(Buffer.byteLength(bodies[2]), 4096);
  const {
    projects: [project],
  } = await (await request('/api/projects')).json();
  assert.deepEqual(project.defaults, data.defaults);
  assert.equal(project.language, 'JS');
  assert.equal(project.name, '新');
  assert.equal(project.framework, value);
});
