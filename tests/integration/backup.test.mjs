import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { copyFileSync, mkdirSync, readdirSync, realpathSync, renameSync } from 'node:fs';
import { setup, git } from '../helpers/review.mjs';
import { isolated, serve } from '../helpers/sqlite.mjs';
import { handle } from '../../app/server/projects.mjs';
import { openRegistry, readProjects } from '../../app/storage/projects.mjs';

const api = '/api/projects/backup';
const password = 'password: hunter2X9z';

test('実HTTPで控えを作り、別のホームへ手順どおりに戻して案件・資料・添付を開ける', async (t) => {
  const { repo, aux } = isolated(t, setup);
  const root = realpathSync(repo),
    base = realpathSync(aux),
    home = join(base, '元'),
    other = join(base, '別の PC'),
    folder = join(base, '控え置き場');
  for (const dir of [home, other, folder]) mkdirSync(dir);
  const post = async (s, url, body, status = 200) => {
    const r = await s.request(url, body);
    const data = await r.json();
    assert.equal(r.status, status, data.error);
    return data;
  };
  const a = await serve(t, home);
  assert.equal((await fetch(new URL(api, a.url))).status, 403);
  const { activeProjectId: projectId } = await post(a, '/api/projects', {
    action: 'create',
    directory: root,
    name: '合成案件',
  });
  // 表示名と、確認の記録に残した日時・名前も控えに入る。
  await post(a, '/api/display-name', { displayName: '記録者' });
  // 認証情報のない仕様書だけなら、自動で付く ID があっても何も知らせない。
  const plain = { action: 'create', projectId, type: 'SPEC', title: '一覧', sourceIds: [] };
  await post(a, '/api/design', { ...plain, content: '一覧を保存する。画面に件数を表示する。' });
  assert.ok(readProjects(openRegistry(null, home)).projects[0].tasks.length);
  const clean = await post(a, api, { action: 'preview', folder });
  assert.deepEqual(clean.secrets, { rows: [], more: 0, unread: 0, complete: true });
  const spec = { action: 'create', projectId, type: 'SPEC', title: '要件', sourceIds: [] };
  await post(a, '/api/design', { ...spec, content: '保存する。\n' + password });
  const saved = readProjects(openRegistry(null, home));
  const attachment =
    '/api/attachments?kind=spec&projectId=' +
    projectId +
    '&ownerId=' +
    saved.projects[0].documents.at(-1).id;
  const bytes = Buffer.from('添付の原本');
  const item = await post(a, attachment + '&action=upload&name=long.md', bytes);

  const table = { action: 'create', projectId, title: '表', purpose: 'review', items: [{ text: '観点' }] };
  const { id: checklistId } = await post(a, '/api/inspection', table);
  const { targets } = await post(a, '/api/inspection');
  await post(a, '/api/inspection', {
    action: 'select',
    projectId,
    checklistId,
    purpose: 'review',
    targetId: targets[0].id,
    targetHash: targets[0].hash,
  });
  const info = await post(a, api);
  assert.equal(info.data, join(home, '.coding-change-review'));
  assert.ok(info.steps.length >= 5);
  const preview = { action: 'preview', folder };
  const stale = await post(a, api, preview);
  const choice = await post(a, api, preview);
  assert.deepEqual(readdirSync(folder), [], '確認だけでは何も書かない');
  assert.equal(choice.projects, 1);
  assert.equal(choice.attachments, 1);
  assert.equal(choice.inGit, false);
  assert.equal(choice.unfinished, 0);
  assert.ok(choice.bytes > 0 && choice.free > 0);
  assert.ok(choice.secrets.rows.some((r) => r.area === '仕様書・設計書など' && r.likely === 1));
  const create = { action: 'create', folder, confirmation: choice.confirmation };
  await post(a, api, { ...create, confirmation: stale.confirmation }, 409);
  await post(a, api, create, 409);
  const again = await post(a, api, preview);
  await post(a, api, { action: 'cancel' });
  await post(a, api, { ...create, confirmation: again.confirmation }, 409);
  const ready = await post(a, api, preview);
  const made = await post(a, api, { ...create, confirmation: ready.confirmation });
  assert.deepEqual(readdirSync(folder), [made.path.slice(folder.length + 1)]);
  assert.ok(made.secrets.rows[0].likely >= 1);
  assert.equal(JSON.stringify([ready, made]).includes('hunter2X9z'), false);
  await post(a, api, { ...create, confirmation: ready.confirmation }, 409);
  const inRepo = await post(a, api, { action: 'preview', folder: root });
  assert.equal(inRepo.inGit, true);
  for (const path of [join(root, '.git'), join(root, '.git', 'refs')])
    assert.equal((await post(a, api, { action: 'preview', folder: path })).inGit, true);
  assert.equal(git(repo, 'status', '--porcelain'), '');

  // 別の PC で一度アプリを起動した後に戻す。
  const fresh = await serve(t, other);
  await fresh.stop();
  const data = join(other, '.coding-change-review');
  renameSync(data, data + '-戻す前');
  mkdirSync(data);
  copyFileSync(join(made.path, 'projects.sqlite'), join(data, 'projects.sqlite'));
  const before = readProjects(openRegistry(null, home));
  await a.stop();
  const restored = await serve(t, other);
  const list = await post(restored, '/api/projects');
  assert.equal(list.activeProjectId, projectId);
  const response = await restored.request(attachment + '&action=download&id=' + item.id);
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(bytes));
  assert.deepEqual(readProjects(openRegistry(null, other)), before);
  assert.equal((await post(restored, '/api/display-name')).displayName, '記録者');
  const [signed] = before.projects[0].signoffs;
  assert.deepEqual([signed.kind, signed.name], ['inspectStart', '記録者']);
  // 作業フォルダの場所が違っても、指定し直して続けられる。
  const moved = join(other, '作業');
  mkdirSync(moved);
  await post(restored, '/api/projects', { action: 'update', id: projectId, directory: moved });
  await restored.stop();
});

test('フォルダ選択の取消・失敗と、通常起動以外を案内する', async (t) => {
  const { aux } = isolated(t, setup);
  const c = openRegistry(null, realpathSync(aux));
  const call = (body, pick, context = c) =>
    handle({ c: context, method: 'POST', url: new URL('http://localhost' + api), body }, pick);
  const body = { action: 'preview', folder: '' };
  const asked = [];
  for (const path of ['backup', 'storage'])
    await handle(
      { c, method: 'POST', url: new URL('http://localhost/api/projects/' + path), body },
      async (...args) => (asked.push(args[0]), null),
    );
  assert.deepEqual(asked, ['backup', undefined]);
  assert.deepEqual(await call(body, async () => null), { cancelled: true });
  await assert.rejects(
    call(body, async () => {
      throw new Error('x');
    }),
    /手入力/,
  );
  await assert.rejects(call(body, async () => null, { dir: aux }), /通常起動/);
  await assert.rejects(
    call({ action: 'preview', folder: join(aux, 'なし') }),
    /フォルダが見つかりません/,
  );
});
