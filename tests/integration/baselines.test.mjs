import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setup } from '../helpers/review.mjs';
import { isolated, serve } from '../helpers/sqlite.mjs';
import { openRegistry, readProjects } from '../../app/storage/projects.mjs';

const paths = [
  'design',
  'tasks',
  'traceability',
  'ai-rules',
  'conflicts',
  'inspection',
  'security',
];

test('2つの実サーバーから同時に固定・解除しても記録を失わず、ほかの結果と AI 用の情報を変えない', async (t) => {
  const { repo, aux } = isolated(t, setup);
  const home = join(realpathSync(aux), 'ホーム');
  mkdirSync(home);
  const servers = [await serve(t, home), await serve(t, home)];
  const [a] = servers;
  const call = async (server, path, body, status = 200) => {
    for (let i = 0; ; i++) {
      const response = await server.request('/api/' + path, body);
      const data = await response.json();
      if (response.status === status && !/操作中|使用中|EPERM|EBUSY/.test(data.error ?? ''))
        return data;
      if (i === 200 || !/操作中|使用中|EPERM|EBUSY/.test(data.error)) assert.fail(data.error);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const { activeProjectId: projectId } = await call(a, 'projects', {
    action: 'create',
    directory: realpathSync(repo),
    name: '合成案件',
  });
  const spec = await call(a, 'design', {
    ...{ projectId, action: 'create', type: 'SPEC', title: '受付' },
    content: '氏名を必須にする',
  });
  const query = '?projectId=' + projectId;
  const results = async () => {
    const all = {};
    for (const path of paths) all[path] = await (await a.request('/api/' + path + query)).text();
    return all;
  };
  const before = await results();
  const { materials } = await call(a, 'baselines' + query);
  const { revision } = materials;
  const made = await Promise.all(
    servers.flatMap((server, n) =>
      [1, 2, 3].map((i) =>
        call(server, 'baselines', {
          ...{ projectId, action: 'create', revision, ids: [spec.id] },
          title: '目印の合意' + n + i,
        }),
      ),
    ),
  );
  const ids = made.map((row) => row.done);
  const { baselines } = await call(a, 'baselines' + query);
  assert.deepEqual(baselines.map((row) => row.id).sort(), ids.toSorted());

  // 同じ基準の版を同時に解除しても、記録は先の1件だけにする。
  const released = await Promise.all(
    servers.map(async (server, n) => {
      for (;;) {
        const body = { projectId, action: 'release', id: ids[0], reason: '目印の理由' + n };
        const response = await server.request('/api/baselines', body);
        const { error } = await response.json();
        if (response.status === 200) return n;
        if (/すでに解除/.test(error)) return null;
        assert.match(error, /操作中|使用中|EPERM|EBUSY/);
      }
    }),
  );
  const winners = released.filter((n) => n !== null);
  assert.equal(winners.length, 1);
  const project = () => readProjects(openRegistry(null, home)).projects[0];
  const row = project().baselines.find(({ id }) => id === ids[0]);
  assert.equal(row.released.reason, '目印の理由' + winners[0]);

  // 同じ工程を2つのサーバーから同時に、基準の版も残して判定しても、判定と基準の版を1組だけ足す。
  const look = await call(a, 'phase-decisions' + query);
  const judged = await Promise.all(
    servers.map(async (server) => {
      for (;;) {
        const response = await server.request('/api/phase-decisions', {
          ...{ projectId, phase: 'design', result: 'done', reason: '目印の判定' },
          shown: look.phases.find((phase) => phase.key === 'design').shown,
          baseline: { title: '目印の同時の版', revision: look.baseline.revision },
        });
        const data = await response.json();
        if (response.status === 200) return data.recorded;
        if (/根拠または判定が変わりました/.test(data.error)) return null;
        assert.match(data.error, /操作中|使用中|EPERM|EBUSY/);
      }
    }),
  );
  const [recorded, ...more] = judged.filter(Boolean);
  assert.deepEqual(more, []);
  const paired = project().baselines.filter((item) => item.title === '目印の同時の版');
  assert.deepEqual(
    project().phaseDecisions.map((item) => [item.id, item.baselineId]),
    [[recorded, paired[0].id]],
  );
  assert.equal(paired.length, 1);

  // 固定と解除では、タスク・対応表・観点表・検査・設計の確認と、相談の材料が1文字も変わらない。
  assert.deepEqual(await results(), before);

  await call(a, 'design', { projectId, action: 'update', id: spec.id, content: '氏名は任意' });
  const at = (item) => call(servers[1], 'baselines' + query + '&id=' + ids[1] + '&item=' + item);
  const shown = await at(spec.id);
  assert.deepEqual([shown.state, shown.body], ['changed', '氏名を必須にする']);
  assert.match((await at('nonfunctional')).body, /可用性/);
  const after = await results();
  for (const [path, text] of Object.entries(after))
    assert.equal(/目印|BASE-/.test(text), false, path);
  assert.equal(JSON.stringify(project().records).includes('BASE-'), false);
});
