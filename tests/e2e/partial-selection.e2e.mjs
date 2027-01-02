import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage, taskRecords } from '../helpers/review-browser.mjs';
import { readFileSync } from 'node:fs';
import { git, setup, patch } from '../helpers/review.mjs';
import { context, snapshot } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

test('部分承認は表示時の選択世代を保持し、送信前と保留中の往復を拒否する', async (t) => {
  const before = Array.from({ length: 24 }, (_, i) => i + '\n').join('');
  const a = reviewWorkspace(t, 'note.txt', before),
    b = setup(t, 'note.txt', before);
  const c = a.registry;
  const root = context(a.repo).root;
  const diff = patch(a.aux, a.repo, before, 'first\n' + before.replace('23\n', 'last\n'));
  const task = { id: 'TASK-a', title: '部分承認', stepId: null, planId: 'PLAN-1' };
  updateProjects(c, (db) => {
    db.activeProjectId = 'a';
    db.projects.push(
      {
        id: 'a',
        name: '同名',
        directory: root,
        ...taskRecords([task]),
        aiRules: {
          instructions: [
            {
              id: 'INSTRUCTION-1',
              taskId: task.id,
              ai: 'Codex',
              instruction: '先頭と末尾',
              policy: { allowedPaths: ['note.txt'], deniedPaths: [], maxFiles: 1, maxLines: 4 },
            },
          ],
        },
        checklists: [
          {
            id: 'CHECKLIST-1',
            purpose: 'implementation',
            title: '確認',
            items: [{ id: 'ITEM-1', text: '範囲' }],
          },
        ],
      },
      { id: 'b', name: '同名', directory: b.repo, records: [], links: [] },
    );
  });
  const { url, request } = await a.launch();
  const path = '/api/implementation/apply';
  const post = async (endpoint, data, status = 200) => {
    const res = await request(endpoint, data);
    assert.equal(res.status, status);
    return res.json();
  };
  const roundTrip = async () => {
    for (const id of ['b', 'a']) await post('/api/projects', { action: 'switch', id });
  };
  const source = { projectId: 'a', taskId: task.id };
  await post('/api/implementation/impact', { ...source, targets: [{ file: 'note.txt' }] });
  const change = await post('/api/implementation/propose', {
    ...source,
    patch: readFileSync(diff, 'utf8'),
    instructionId: 'INSTRUCTION-1',
    checklistId: 'CHECKLIST-1',
    annotations: ['先頭', '末尾'].map((reason) => ({ reason, itemId: 'ITEM-1' })),
  });
  const gitState = ({ repo, file }) => [snapshot(context(repo)), readFileSync(file)];
  const history = () => [gitState(a), gitState(b), readProjects(c).projects];
  const initial = history();
  const body = {
    ...source,
    gitRoot: root,
    selectionRevision: 1,
    changeId: change.id,
    digest: change.digest,
    approved: true,
    blockIds: [change.blocks[0].id],
  };
  for (const selectionRevision of [
    undefined,
    null,
    '1',
    true,
    -1,
    1.5,
    2,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    await post(path, { ...body, selectionRevision }, 409);
  }
  for (const fields of [{ gitRoot: undefined }, { gitRoot: b.repo }, { projectId: 'b' }])
    await post(path, { ...body, ...fields }, 409);
  assert.deepEqual(history(), initial);
  const page = await reviewPage(t);
  page.setDefaultTimeout(15000);
  const check = page.locator('#ai-review input').first();
  const button = page.locator('#ai-review button.primary');
  const submit = async () => {
    await check.check();
    await button.click();
  };
  // 拒否された画面は案件を読み直し、サーバーが Git を使う。終わるまで待ち、ロックの取り合いを避ける。
  const settled = () => page.locator('#impl-work:not([inert])').waitFor();
  const response = () => page.waitForResponse((r) => r.url().endsWith(path));
  await page.goto(url.origin + '/review?view=blocks' + url.hash);
  await check.waitFor();
  await roundTrip();
  const stale = response();
  await submit();
  const sent = await stale;
  assert.equal(sent.status(), 409);
  assert.deepEqual(sent.request().postDataJSON(), body);
  await settled();
  assert.deepEqual(history(), initial);
  await page.reload();
  const held = Promise.withResolvers();
  await page.route('**' + path, (route) => held.resolve(route), { times: 1 });
  const refused = response();
  await submit();
  const route = await held.promise;
  assert.deepEqual(route.request().postDataJSON(), { ...body, selectionRevision: 3 });
  await roundTrip();
  await route.continue();
  assert.equal((await refused).status(), 409);
  await settled();
  await post(path, { ...body, selectionRevision: 3 }, 409);
  assert.deepEqual(history(), initial);
  await page.reload();
  const accepted = response();
  await submit();
  const result = await accepted;
  assert.equal(result.status(), 200);
  assert.deepEqual(result.request().postDataJSON(), { ...body, selectionRevision: 5 });
  assert.equal(git(a.repo, 'show', ':note.txt'), 'first\n' + before);
  assert.equal(readFileSync(a.file, 'utf8'), 'first\n' + before);
  assert.equal(git(a.repo, 'rev-parse', 'HEAD').trim(), initial[0][0].head);
  assert.deepEqual(gitState(b), initial[1]);
  const projects = readProjects(c).projects;
  assert.deepEqual(projects[1], initial[2][1]);
  const record = projects[0].records.find((r) => r.id === change.id);
  assert.equal(record.approvals.length, 1);
  assert.equal(record.blocks.length, 1);
  assert.equal(record.status, 'proposed');
});
