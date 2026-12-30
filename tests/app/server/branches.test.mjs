import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from '../../helpers/github.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import { handle } from '../../../app/server/branches.mjs';
import { git } from '../../helpers/review.mjs';

function setup(t) {
  const c = fixture(t);
  const task = { id: 'a', planId: 'p', title: '手動', dependsOn: [] };
  updateProjects(c, (db) =>
    Object.assign(db.projects[0], {
      githubRepositoryId: 5,
      plans: [{ id: 'p' }, { id: 'q' }],
      tasks: [task],
    }),
  );
  const context = {
    projectId: 'PROJECT-1',
    planId: 'p',
    repositoryId: 5,
    selectionRevision: 1,
    githubLinkVersion: null,
    version: 'v',
    names: ['main'],
  };
  const url = new URL('http://localhost/api/tasks/branches');
  const history = { ...context, status: 'ok', branches: [{ name: 'main', sha: 'a' }] };
  const get = ({ url }) =>
    url.pathname.endsWith('history') ? history : { version: 'v', login: 'test' };
  const call = (action, fields = {}, read = get) =>
    handle(
      {
        url,
        c,
        method: 'POST',
        body: JSON.parse(JSON.stringify({ ...context, base: 'main', sha: 'a', action, ...fields })),
      },
      read,
    );
  return { c, history, call, task, get };
}
test('旧登録nullを許可し、タスク追加後も手修正を保持。他計画と別リポジトリは分離', async (t) => {
  const { c, call, task } = setup(t);
  const { rows, revision } = await call('open');
  Object.assign(rows[0], {
    manual: ['order', 'branchName'],
    order: 3,
    branchName: 'custom',
    assignee: '人',
  });
  const saved = await call('save', { rows, revision });
  await assert.rejects(call('save', { rows, revision }), /変わり/);
  updateProjects(c, (db) => db.projects[0].tasks.push({ ...task, id: 'b', dependsOn: ['a'] }));
  await assert.rejects(call('save', saved), /変わり/);
  const data = await call('open');
  assert.equal(data.revised, true);
  assert.equal(data.rows[0].branchName, 'custom');
  assert.equal(data.rows[0].assignee, '人');
  assert.equal(data.rows[1].order, 4);
  assert.equal((await call('open', { planId: 'q' })).rows.length, 0);
  updateProjects(c, (db) => {
    db.projects[0].githubRepositoryId = 6;
  });
  assert.equal((await call('open', { repositoryId: 6 })).rows[0].order, 1);
});

test('紐付け世代欠落、取得後の実名衝突、先端変更、案件・紐付け往復は保存内容を変更しない', async (t) => {
  const { c, call, history, get } = setup(t);
  const { rows, revision } = await call('open');
  const args = { rows, revision };
  await assert.rejects(call('save', { ...args, githubLinkVersion: undefined }), /変わり/);
  await assert.rejects(call('save', { ...args, sha: 'old' }), /変わり/);
  history.branches.push({ name: 'task/a', sha: 'b' });
  await assert.rejects(call('save', args), /衝突/);
  history.branches.pop();
  const saved = await call('save', args);
  const before = readProjects(c).projects[0].branchPlans;
  saved.rows[0].assignee = 'AI Bot';
  await assert.rejects(
    call('save', saved, async (req) => {
      if (req.url.pathname.endsWith('history')) {
        for (const id of [6, 5])
          updateProjects(c, (db) =>
            Object.assign(db.projects[0], {
              githubRepositoryId: id,
              githubLinkVersion: 'version-' + id,
            }),
          );
      }
      return get(req);
    }),
    /変わり/,
  );
  for (const id of [null, 'PROJECT-1'])
    updateProjects(c, (db) => {
      db.activeProjectId = id;
    });
  await assert.rejects(call('save', { ...saved, githubLinkVersion: 'version-5' }), /変わり/);
  assert.deepEqual(readProjects(c).projects[0].branchPlans, before);
});

test('ローカルの取得と保存で対象・選択世代・タスク・枝先の変化を拒否', async (t) => {
  const { c } = setup(t);
  const request = (action, fields = {}) =>
    handle(
      {
        c,
        url: new URL('http://localhost/api/tasks/branches'),
        method: 'POST',
        body: { projectId: 'PROJECT-1', planId: 'p', gitRoot: c.root, action, ...fields },
      },
      () => assert.fail(),
    );
  const target = await request('localTarget');
  const data = await request('localOpen', target);
  const item = { ...target, ...data.branches[0], taskId: 'a' };
  for (const fields of [
    { taskId: 'other' },
    { planId: 'q' },
    { gitRoot: c.dir },
    { activeProjectId: null },
    { selectionRevision: null },
    { sha: 'bad' },
    { ref: 'refs/heads/no' },
    { repositoryId: 5 },
  ])
    await assert.rejects(request('localLink', { ...item, ...fields }));
  git(c.root, 'branch', 'gone');
  const gone = (await request('localOpen', target)).branches.find((b) => b.ref.endsWith('/gone'));
  git(c.root, 'branch', '-D', 'gone');
  await assert.rejects(request('localLink', { ...item, ...gone }));
  for (const id of [null, 'PROJECT-1']) {
    updateProjects(c, (db) => {
      db.activeProjectId = id;
    });
    await assert.rejects(request('localOpen', target));
    await assert.rejects(request('localLink', item));
  }
  const fresh = await request('localTarget');
  updateProjects(c, (db) => {
    db.projects[0].tasks[0].title = '変更';
  });
  await assert.rejects(request('localLink', { ...item, ...fresh }));
  assert.equal(readProjects(c).projects[0].localBranchLinks, undefined);
});

test('消失した関連の解除は表示時の対象と一致した場合だけ許可し、同名の再作成と旧解除を拒否', async (t) => {
  const { c } = setup(t);
  const request = (action, fields = {}) =>
    handle(
      {
        c,
        url: new URL('http://localhost/api/tasks/branches'),
        method: 'POST',
        body: { projectId: 'PROJECT-1', planId: 'p', gitRoot: c.root, action, ...fields },
      },
      () => assert.fail(),
    );
  const snapshot = async () => {
    const target = await request('localTarget');
    const { branches, links } = await request('localOpen', target);
    return {
      target,
      item: { ...target, ...branches.find((b) => b.ref === 'refs/heads/temp'), taskId: 'a' },
      saved: { ...target, ...links[0] },
    };
  };
  git(c.root, 'branch', 'temp');
  const first = await snapshot();
  await request('localLink', first.item);
  const active = await snapshot();
  assert.equal(active.saved.state, 'active');
  git(c.root, 'branch', '-m', 'temp', 'other');
  const gone = await snapshot();
  assert.equal(gone.saved.state, 'missing');
  for (const invalid of [
    { token: null },
    { taskId: 'b' },
    { planId: 'q' },
    { ref: 'refs/heads/other' },
    { gitRoot: c.dir },
    { selectionRevision: 0 },
    { sha: first.item.sha },
  ]) {
    await assert.rejects(request('localUnlink', { ...gone.saved, ...invalid }));
  }
  await assert.rejects(request('localConfirm', gone.saved));
  git(c.root, 'branch', 'temp');
  await assert.rejects(request('localUnlink', gone.saved));
  const recreated = await snapshot();
  assert.equal(recreated.saved.state, 'uncertain');
  await assert.rejects(request('localUnlink', active.saved));
  await assert.rejects(request('localLink', recreated.item));
  await request('localConfirm', recreated.saved);
  const renewed = await snapshot();
  assert.equal(renewed.saved.state, 'active');
  await assert.rejects(
    request('localUnlink', { ...active.saved, revision: renewed.target.revision }),
  );
  git(c.root, 'branch', '-D', 'temp');
  const missing = await snapshot();
  updateProjects(c, (db) => {
    db.projects[0].tasks[0].title = 'changed';
  });
  await assert.rejects(request('localUnlink', missing.saved));
  const current = await snapshot();
  await request('localUnlink', current.saved);
  assert.deepEqual(readProjects(c).projects[0].localBranchLinks, []);
});
