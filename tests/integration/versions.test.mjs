import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setup } from '../helpers/review.mjs';
import { isolated, serve } from '../helpers/sqlite.mjs';
import { openRegistry, readProjects } from '../../app/storage/projects.mjs';
import { transaction } from '../../app/storage/sqlite.mjs';
import { listVersions, readVersion } from '../../app/storage/versions.mjs';

test('2つの実サーバーから同時に保存しても版が残り、控えから別のホームへ戻せる', async (t) => {
  const { repo, aux } = isolated(t, setup);
  const base = realpathSync(aux),
    home = join(base, '元'),
    other = join(base, '別の PC'),
    folder = join(base, '置き場');
  for (const dir of [home, other, folder]) mkdirSync(dir);
  const servers = [await serve(t, home), await serve(t, home)];
  const post = async (server, url, body) => {
    for (let i = 0; ; i++) {
      const response = await server.request(url, body);
      const data = await response.json();
      if (response.status === 200) return data;
      if (i === 200 || !/操作中|使用中|EPERM|EBUSY/.test(data.error)) assert.fail(data.error);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const [a, b] = servers;
  const { activeProjectId: projectId } = await post(a, '/api/projects', {
    action: 'create',
    directory: realpathSync(repo),
    name: '合成案件',
  });
  const create = (title) =>
    post(a, '/api/design', {
      action: 'create',
      projectId,
      type: 'DESIGN',
      title,
      content: title + '0',
      sourceIds: [],
    });
  const [first, second] = [await create('甲'), await create('乙')];
  const update = (server, id, content) =>
    post(server, '/api/design', { action: 'update', projectId, id, content });
  // 別々の資料と、同じ資料の両方を、2つのサーバーから保存する。
  await Promise.all(
    servers.map(async (server, n) => {
      for (let i = 1; i <= 5; i++) {
        await update(server, [first, second][n].id, '甲乙'[n] + i);
        await update(server, first.id, '共通' + n + i);
      }
    }),
  );
  const bodies = (c, id) =>
    transaction(c, (sql) =>
      listVersions(sql, projectId, id).map(({ no, saved }, i) => {
        assert.equal(no, i + 1);
        assert.ok(saved);
        return readVersion(sql, projectId, id, no).body;
      }),
    );
  const c = openRegistry(null, home);
  assert.deepEqual(bodies(c, second.id), ['乙0', '乙1', '乙2', '乙3', '乙4', '乙5']);
  const mixed = bodies(c, first.id);
  assert.deepEqual(
    mixed.toSorted(),
    ['甲0', ...[1, 2, 3, 4, 5].flatMap((i) => ['甲' + i, '共通0' + i, '共通1' + i])].toSorted(),
  );
  const saved = readProjects(c);
  assert.equal(mixed.at(-1), saved.projects[0].documents.find((d) => d.id === first.id).content);

  // 過去の本文は、案件の記録にも、画面や相談が使う API にも入らない。
  assert.equal(JSON.stringify(saved).includes('乙3'), false);
  for (const path of ['/api/design', '/api/traceability', '/api/tasks', '/api/ai-rules'])
    assert.equal(
      (await (await a.request(path + '?projectId=' + projectId)).text()).includes('乙3'),
      false,
      path,
    );

  // 過去の版だけに残る値も、作る前とできた控えの両方で知らせる。
  await update(a, second.id, 'password: hunter2X9z');
  await update(b, second.id, '乙7');
  const backup = '/api/projects/backup';
  const ready = await post(a, backup, { action: 'preview', folder });
  const row = { project: '合成案件', area: '資料の過去の版', likely: 1, possible: 0 };
  assert.deepEqual(ready.secrets.rows, [row]);
  const { confirmation } = ready;
  const made = await post(a, backup, { action: 'create', folder, confirmation });
  assert.deepEqual(made.secrets.rows, [row]);
  const data = join(other, '.coding-change-review');
  mkdirSync(data);
  copyFileSync(join(made.path, 'projects.sqlite'), join(data, 'projects.sqlite'));
  const restored = await serve(t, other);
  await update(restored, second.id, '乙8');
  assert.deepEqual(bodies(openRegistry(null, other), second.id).slice(-3), [
    'password: hunter2X9z',
    '乙7',
    '乙8',
  ]);
  assert.equal(bodies(c, second.id).at(-1), '乙7');
});
