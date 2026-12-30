import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage } from '../helpers/review-browser.mjs';
import { readFileSync } from 'node:fs';
import { git, run, setup, patch, planFile } from '../helpers/review.mjs';
import { context, snapshot } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

test('工程承認POSTの保留中に別案件へ往復したら拒否し、再表示後だけ適用する', async (t) => {
  const a = reviewWorkspace(t);
  const b = setup(t);
  for (const { repo, aux } of [a, b]) {
    run(repo, 'start', planFile(aux));
    run(repo, 'propose', 'prepare', patch(aux, repo, 'initial\n', 'accepted\n'));
  }
  const { url, request } = await a.launch();
  const post = async (data) => {
    const response = await request('/api/projects', data);
    assert.equal(response.status, 200);
    return response.json();
  };
  const create = async (directory) =>
    (await post({ action: 'create', name: '同名', directory })).activeProjectId;
  const idB = await create(b.repo);
  const idA = await create(a.repo);
  const c = context(a.repo);
  const snapshot = ({ repo, file }) => [
    git(repo, 'rev-parse', 'HEAD'),
    git(repo, 'write-tree'),
    git(repo, 'status', '--porcelain'),
    readFileSync(file),
    readFileSync(context(repo).file),
  ];
  const before = [snapshot(a), snapshot(b), readProjects(a.registry).projects];
  const page = await reviewPage(t);
  page.setDefaultTimeout(15000);
  const held = Promise.withResolvers();
  await page.route('**/api/apply', (route) => held.resolve(route), { times: 1 });
  const approve = async () => {
    await page.locator('#confirmed').check();
    await page.locator('#apply').click();
  };
  const response = () => page.waitForResponse((r) => r.url().endsWith('/api/apply'));
  await page.goto(url.origin + '/review?view=cli' + url.hash);
  const refused = response();
  await approve();
  const route = await held.promise;
  const sent = route.request().postDataJSON();
  assert.equal(sent.activeProjectId, idA);
  assert.equal(sent.gitRoot, c.root);
  assert.equal(sent.selectionRevision, 2);
  await post({ action: 'switch', id: idB });
  await post({ action: 'switch', id: idA });
  await route.continue();
  assert.equal((await refused).status(), 409);
  assert.deepEqual([snapshot(a), snapshot(b), readProjects(a.registry).projects], before);
  await page.reload();
  const accepted = response();
  await approve();
  const result = await accepted;
  assert.equal(result.request().postDataJSON().selectionRevision, 4);
  assert.equal(result.status(), 200);
  assert.equal(git(a.repo, 'show', ':note.txt'), 'accepted\n');
  assert.deepEqual(snapshot(b), before[1]);
});

test('同一差分の工程でも表示した案件と Git ルートの組だけを承認する', async (t) => {
  const { registry, launch, ...first } = reviewWorkspace(t);
  const repos = ['a', 'b'].map((name) => {
    const { repo, aux, file } = name === 'a' ? first : setup(t);
    run(repo, 'start', planFile(aux, ['same']));
    run(repo, 'propose', 'same', patch(aux, repo, 'initial\n', 'updated\n'));
    const c = context(repo);
    return { id: 'PROJECT-' + name, c, file };
  });
  const [a, b] = repos;
  updateProjects(registry, (db) => {
    db.activeProjectId = a.id;
    db.projects = repos.map(({ id, c }) => ({
      id,
      name: id,
      directory: c.root,
      records: [],
      links: [],
    }));
  });
  const { url, request } = await launch();
  const page = await reviewPage(t);
  const sent = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/apply')) sent.push(r.postDataJSON());
  });
  const state = () =>
    repos.map(({ c, file }) => [
      snapshot(c),
      readFileSync(file, 'utf8'),
      readFileSync(c.file, 'utf8'),
    ]);
  const initial = state();
  const hash = JSON.parse(initial[0][2]).steps[0].digest;
  assert.equal(JSON.parse(initial[1][2]).steps[0].digest, hash);
  const selectionRevision = readProjects(registry).selectionRevision;
  const approval = {
    activeProjectId: a.id,
    gitRoot: a.c.root,
    selectionRevision,
    id: 'same',
    hash,
    approved: true,
  };
  const reject = async (body) => {
    const res = await request('/api/apply', body);
    assert.equal(res.status, 409);
    assert.deepEqual(state(), initial);
  };
  await page.goto(url.origin+'/review?view=cli'+url.hash);
  const confirm = page.locator('#confirmed');
  const apply = page.locator('#apply');
  const confirmAfterLoad = async (target) => {
    // 工程の表示後も実装支援の初期照合が続く。途中で案件を替えるとナビがページを再読込する。
    await page.locator('#impl-message').filter({ hasText: 'タスクがありません' }).waitFor({state:'attached'});
    assert.ok((await page.locator('#project-name').innerText()).includes(target.id));
    assert.ok((await page.locator('#cli-target').innerText()).includes(target.c.root));
    await confirm.check();
  };
  await confirmAfterLoad(a);
  await reject({ ...approval, activeProjectId: b.id });
  await reject({ ...approval, gitRoot: b.c.root });
  // 表示後・事前照合前に往復しても、現在の世代を補完して通さない。
  const switchTo = async (id) => {
    const res = await request('/api/projects', { action: 'switch', id });
    assert.equal(res.status, 200);
  };
  await switchTo(b.id);
  await switchTo(a.id);
  // エラー表示は再取得より早い。GET の git status と試験の write-tree を並行させない。
  const applyAndRefresh = async (target, revision, expectedStatus) => {
    const previous = await page.locator('#proposal h3').elementHandle();
    let checked, posted;
    const refreshed = page.waitForResponse((response) => {
      const method = response.request().method();
      if (method === 'GET' && response.url().endsWith('/api/projects')) checked = response;
      if (method === 'POST' && response.url().endsWith('/api/apply')) posted = response;
      return (
        (expectedStatus ? posted : checked) &&
        method === 'GET' &&
        response.url().endsWith('/api/state')
      );
    });
    await apply.click();
    const response = await refreshed;
    assert.equal(checked.status(), 200);
    assert.equal((await checked.json()).activeProjectId, target.id);
    assert.equal(posted?.status(), expectedStatus);
    assert.equal(response.status(), 200);
    const model = await response.json();
    assert.equal(model.activeProjectId, target.id);
    assert.equal(model.gitRoot, target.c.root);
    assert.equal(model.selectionRevision, revision);
    // 同じ案件・差分の再表示でも、前の見出しが置換されたことを確認する。
    await page.waitForFunction((heading) => !heading.isConnected, previous);
    assert.ok((await page.locator('#cli-target').innerText()).includes(target.c.root));
  };
  await applyAndRefresh(a, selectionRevision + 2, 409);
  await page.locator('#confirmed:enabled:not(:checked)').waitFor();
  assert.ok(await apply.isDisabled());
  assert.deepEqual(sent, [approval]);
  assert.deepEqual(state(), initial);
  await page.reload();
  await confirmAfterLoad(a);
  await switchTo(b.id);
  await applyAndRefresh(b, selectionRevision + 3);
  await page.locator('#message').filter({ hasText: '承認先' }).waitFor();
  assert.deepEqual(sent, [approval]);
  await reject(approval);
  await page.reload();
  await confirmAfterLoad(b);
  await applyAndRefresh(b, selectionRevision + 3, 200);
  await page.locator('#message').filter({ hasText: '適用しました' }).waitFor();
  assert.deepEqual(sent, [
    approval,
    {
      ...approval,
      activeProjectId: b.id,
      gitRoot: b.c.root,
      selectionRevision: selectionRevision + 3,
    },
  ]);
  assert.deepEqual(state()[0], initial[0]);
  assert.equal(git(b.c.root, 'show', ':note.txt'), 'updated\n');
  assert.equal(JSON.parse(readFileSync(b.c.file, 'utf8')).steps[0].status, 'applied');
});
