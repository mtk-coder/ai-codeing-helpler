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
import { setup, launch, git } from '../helpers/review.mjs';

async function pickerPage(t, c, pick) {
  let url;
  const log = t.mock.method(console, 'log', (line) => {
    url = new URL(line.split('Dashboard: ')[1]);
  });
  const routes = new Map([['projects', (args) => handle(args, pick)]]);
  const srv = server(c, 0, routes);
  t.after(() => srv.close());
  await once(srv, 'listening');
  log.mock.restore();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(url.origin + '/projects' + url.hash);
  return page;
}

test('全角空白で終わるGitを選択・手入力し、保存・再読込・切替後も兄弟と区別する', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const plain = join(realpathSync(aux), 'git-test');
  const exact = plain + '\u3000';
  for (const path of [plain, exact]) {
    mkdirSync(path);
    git(path, 'init', '-q');
  }
  const page = await pickerPage(t, c, () => exact);
  const directory = page.getByLabel('ディレクトリの絶対パス');
  const name = page.getByLabel('プロジェクト名');
  const save = async (message) => {
    await page.locator('#save').click();
    await page.getByText(message, { exact: true }).waitFor();
  };
  await name.fill('選択先');
  await page.locator('#pick').click();
  await page
    .locator('#folder')
    .getByText(/Git ルート/)
    .waitFor();
  assert.equal(
    await page.locator('#folder').textContent(),
    '選択先（登録候補） ' + exact + '\nGit ルート ' + exact,
  );
  assert.equal(await directory.inputValue(), exact);
  assert.equal(readProjects(c).activeProjectId, null);
  await save('登録しました。');
  const id = readProjects(c).activeProjectId;
  assert.equal(readProjects(c).projects[0].directory, exact);
  await name.fill('改名');
  await save('保存しました。');
  await page.reload();
  await page.getByText(id, { exact: true }).waitFor();
  assert.equal(await directory.inputValue(), exact);
  await directory.fill(plain);
  await save('保存しました。');
  assert.equal(readProjects(c).projects[0].directory, plain);
  await page.locator('#add').click();
  await name.fill('手入力');
  await directory.fill(exact);
  await save('登録しました。');
  const manual = readProjects(c).activeProjectId;
  assert.notEqual(manual, id);
  await page.getByRole('button', { name: '改名', exact: true }).click();
  await page.getByText(id, { exact: true }).waitFor();
  assert.equal(await directory.inputValue(), plain);
  await page.getByRole('button', { name: '手入力', exact: true }).click();
  await page.getByText(manual, { exact: true }).waitFor();
  const db = readProjects(c);
  assert.equal(db.activeProjectId, manual);
  assert.equal(db.projects.find((p) => p.id === manual).directory, exact);
  assert.equal(await directory.inputValue(), exact);
});

test('選択・取消・失敗・復帰・切替で登録候補だけを更新する', async (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const sub = join(c.root, '日本語 空白');
  mkdirSync(sub);
  let pick = () => null;
  let calls = 0;
  const page = await pickerPage(t, c, () => {
    calls++;
    return pick();
  });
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
  await page.locator('#advanced summary').click();
  await page.locator('[name=defaults]').fill(JSON.stringify(data.defaults));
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
  // 画面から巨大な文字列を転送せず、ブラウザ内でUTF-8上限の1バイト超を生成。
  await page.locator('[name=framework]').evaluate(
    (input, size) => {
      input.value = 'あ' + 'x'.repeat(16777217 - size);
    },
    Buffer.byteLength(JSON.stringify({ action: 'update', framework: 'あ' })),
  );
  await save();
  await page
    .locator('#message')
    .filter({ hasText: /変更内容が16 MiB/ })
    .waitFor();
  assert.equal(bodies.length, 2);
  const unchanged = await (await request('/api/projects')).json();
  assert.equal(unchanged.projects[0].framework, '');
  assert.deepEqual(unchanged.projects[0].defaults, data.defaults);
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
