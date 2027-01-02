import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setup } from '../helpers/review.mjs';
import { isolated, serve } from '../helpers/sqlite.mjs';
import { textVersion } from '../../app/core/version.mjs';
import { openRegistry, readProjects } from '../../app/storage/projects.mjs';

const paths = ['traceability', 'ai-rules', 'inspection', 'security', 'phase-decisions'];
const locked = /操作中|使用中|EPERM|EBUSY/;

test('2つの実サーバーから同時に登録・採否・保存しても、二重にも失いもせず、ほかの結果と AI 用の情報に出さない', async (t) => {
  const { repo, aux } = isolated(t, setup);
  const home = join(realpathSync(aux), 'ホーム');
  mkdirSync(home);
  const servers = [await serve(t, home), await serve(t, home)];
  const [a, b] = servers;
  // 保存の順番待ちの間だけ送り直し、成否はそのまま返す。
  const send = async (server, path, body) => {
    for (let i = 0; i < 400; i++) {
      const response = await server.request('/api/' + path, body);
      const data = await response.json();
      if (response.ok || !locked.test(data.error)) return { status: response.status, data };
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail('保存の順番が来ませんでした。');
  };
  const call = async (...args) => {
    const { status, data } = await send(...args);
    assert.equal(status, 200, data.error);
    return data;
  };
  const { activeProjectId: projectId } = await call(a, 'projects', {
    action: 'create',
    directory: realpathSync(repo),
    name: '合成案件',
  });
  const spec = await call(a, 'design', {
    ...{ projectId, action: 'create', type: 'SPEC', title: '貸出' },
    content: '期限は7日',
  });
  const query = '?projectId=' + projectId;
  const project = () => readProjects(openRegistry(null, home)).projects[0];
  const results = async () => {
    const all = {};
    const { changeRequests, ...design } = await call(a, 'design' + query);
    const [task] = project().tasks;
    for (const path of [
      'report',
      'tasks' + query + '&planId=' + task.planId,
      'conflicts' + query + '&taskId=' + task.id,
      ...paths.map((path) => path + query),
    ]) {
      const response = await a.request('/api/' + path);
      all[path] = await response.text();
      assert.equal(response.status, 200, path + all[path]);
    }
    return [{ ...all, design: JSON.stringify(design) }, changeRequests];
  };
  const [before] = await results();

  // 応答が届かず両方のサーバーへ送り直した登録は1件、別々の登録はすべて残す。
  const create = (server, key, title) =>
    call(server, 'ledger', {
      ...{ projectId, action: 'createRequest', key, title, content: '目印の依頼' },
      ...{ reason: '目印の事情', impact: '目印の影響', specIds: [spec.id] },
    });
  const key = randomUUID();
  const made = await Promise.all(
    servers.flatMap((server, n) => [
      create(server, key, '目印の同じ登録'),
      ...[1, 2].map((i) => create(server, randomUUID(), '目印の登録' + n + i)),
    ]),
  );
  const ids = new Set(made.map((row) => row.done));
  assert.equal(ids.size, 5);
  const rows = project().changeRequests;
  assert.deepEqual(rows.map((row) => row.id).sort(), [...ids].sort());
  assert.deepEqual(
    rows.map((row) => row.number),
    [1, 2, 3, 4, 5],
  );

  // 同じ表示から同時に決めた採否は、先の1件だけを残す。
  const id = 'CR-' + key;
  const { shown } = (await call(a, 'ledger' + query)).requests.find((row) => row.id === id);
  const decided = await Promise.all(
    servers.map((server, n) =>
      send(server, 'ledger', {
        ...{ projectId, action: 'decideRequest', id, shown },
        ...{ decision: 'adopted', reason: '目印の採否' + n },
      }),
    ),
  );
  assert.deepEqual(decided.map((row) => row.status).sort(), [200, 409]);
  const saved = () => project().changeRequests.find((row) => row.id === id);
  const winner = decided.findIndex((row) => row.status === 200);
  assert.deepEqual(
    saved().history.map((row) => row.reason),
    ['目印の採否' + winner],
  );

  // 登録と採否では、ほかの画面の結果と AI に渡す材料が1文字も変わらない。
  const [after, adopted] = await results();
  assert.deepEqual(after, before);
  assert.deepEqual(
    adopted.map((row) => row.id),
    [id],
  );

  // 同じ版から同時に直した保存は、先の1件の本文と版だけを残す。
  const edits = await Promise.all(
    servers.map((server, n) =>
      send(server, 'design', {
        ...{ projectId, action: 'update', id: spec.id, content: '期限は14日' + n },
        changeRequest: { id, seen: textVersion('期限は7日') },
      }),
    ),
  );
  assert.deepEqual(edits.map((row) => row.status).sort(), [200, 409]);
  const content = '期限は14日' + edits.findIndex((row) => row.status === 200);
  assert.equal(project().documents.find((doc) => doc.id === spec.id).content, content);
  assert.deepEqual(
    saved().edits.map((edit) => [edit.before, edit.after]),
    [[textVersion('期限は7日'), textVersion(content)]],
  );

  // 変更要求を選ばない保存と、別の変更要求の変更は、同時でもどちらも残る。
  const other = (await call(a, 'ledger' + query)).requests.find((row) => row.id !== id);
  await Promise.all([
    call(a, 'design', { projectId, action: 'update', id: spec.id, content: '期限は21日' }),
    call(b, 'ledger', {
      ...{ projectId, action: 'updateRequest', id: other.id, revision: other.revision },
      ...{ title: other.title, content: '目印の直した依頼', reason: '', impact: '' },
      specIds: [spec.id],
    }),
  ]);
  assert.equal(project().documents.find((doc) => doc.id === spec.id).content, '期限は21日');
  assert.equal(
    project().changeRequests.find((row) => row.id === other.id).content,
    '目印の直した依頼',
  );
  assert.equal(saved().edits.length, 1);

  const [last] = await results();
  for (const [path, text] of Object.entries(last)) assert.equal(/目印|CR-/.test(text), false, path);
  assert.equal(/目印|CR-/.test(JSON.stringify({ ...project(), changeRequests: [] })), false);
});
