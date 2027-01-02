import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setup } from '../../helpers/review.mjs';
import { server } from '../../../app/server/web.mjs';
import { handle } from '../../../app/server/nonfunctional.mjs';
import { textLimit } from '../../../app/services/design/nonfunctional.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';

function registry(t) {
  const { repo, aux } = setup(t);
  const c = { root: repo, dir: aux };
  updateProjects(c, (db) => {
    // 非機能要件の欄がない、以前の版の案件。
    db.projects = ['A', 'B'].map((id) => ({
      id,
      name: id,
      directory: repo,
      links: [],
      records: [],
    }));
    db.activeProjectId = 'A';
  });
  return c;
}

test('HTTPで古い案件を開いて保存し、別案件・古い版・認証なしを拒否する', async (t) => {
  const c = registry(t);
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.slice('Dashboard: '.length));
  });
  const srv = server(c, 0);
  t.after(() => srv.close());
  await once(srv, 'listening');
  const headers = {
    Authorization: 'Bearer ' + base.hash.slice(1),
    Origin: base.origin,
    'Content-Type': 'application/json',
  };
  const call = async (body, status = 200, opts = headers) => {
    const response = await fetch(
      new URL('/api/nonfunctional' + (body ? '' : '?projectId=A'), base),
      {
        headers: opts,
        ...(body ? { method: 'POST', body: JSON.stringify({ projectId: 'A', ...body }) } : {}),
      },
    );
    assert.equal(response.status, status);
    return response.json();
  };
  const script = await fetch(new URL('/static/pages/design/nonfunctional.js', base));
  assert.equal(script.status, 200);
  const before = await call();
  assert.deepEqual([before.projectId, before.revision, before.items.length], ['A', null, 6]);
  assert.equal(readProjects(c).projects[0].nonfunctional, undefined, '開くだけでは保存しない');
  const { selectionRevision } = readProjects(c);

  // 全分類を上限まで入力しても送信できる。
  const long = '目'.repeat(textLimit);
  const items = Object.fromEntries(
    before.items.map(({ key }) => [key, { decision: 'needed', target: long, reason: long }]),
  );
  const saved = await call({ revision: null, items });
  assert.ok(saved.items.every((row) => row.state === '入力済み' && row.target === long));
  assert.deepEqual(await call(), saved);
  assert.match((await call({ revision: null, items }, 409)).error, /別の画面/);
  assert.match(
    (await call({ projectId: 'B', revision: null, items }, 409)).error,
    /プロジェクトが変わりました/,
  );
  await call({ revision: saved.revision, items }, 403, { ...headers, Authorization: '' });
  await call({ revision: saved.revision, items }, 403, { ...headers, Origin: 'https://x.invalid' });
  assert.deepEqual(await call(), saved);
  assert.equal(readProjects(c).projects[1].nonfunctional, undefined);
  assert.equal(readProjects(c).selectionRevision, selectionRevision);
});

test('対象外の経路を通過し、作業中でない案件は読まない', (t) => {
  const c = registry(t);
  const get = (path) => handle({ c, method: 'GET', url: new URL(path, 'http://localhost') });
  assert.equal(get('/api/nonfunctional/x?projectId=A'), undefined);
  assert.throws(() => get('/api/nonfunctional?projectId=B'), /プロジェクトが変わりました/);
  assert.throws(() => get('/api/nonfunctional'), /プロジェクトが変わりました/);
});
