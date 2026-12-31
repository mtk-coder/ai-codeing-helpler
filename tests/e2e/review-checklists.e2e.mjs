import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage, taskRecords } from '../helpers/review-browser.mjs';
import { git, patch } from '../helpers/review.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

test('案件・工程・タスクの実装観点を解決し、不明時は明示選択を待つ', async (t) => {
  const { repo, registry: c, launch } = reviewWorkspace(t);
  const task = (id, extra = {}) => ({ id, title: id, stepId: null, planId: 'PLAN-1', ...extra });
  const step = { stepId: 'STEP-1', planId: 'PLAN-1' };
  const linkedTask = 'TASK-00000000-0000-4000-8000-000000000003';
  const project = {
    id: 'PROJECT-1',
    name: '試験案件',
    directory: repo,
    defaults: { checklistIds: { implementation: 'CHECKLIST-1' } },
    ...taskRecords(
      [
        task('TASK-1'),
        task('TASK-2', step),
        task(linkedTask, { ...step, checklistIds: { implementation: 'CHECKLIST-3' } }),
        task('TASK-4', { ...step, checklistIds: { implementation: 'CHECKLIST-removed' } }),
      ],
      [
        {
          id: 'PLAN-1',
          steps: [{ id: 'STEP-1', title: '工程', checklistIds: { implementation: 'CHECKLIST-2' } }],
        },
      ],
    ),
    checklists: [1, 2, 3].map((n) => ({
      id: 'CHECKLIST-' + n,
      purpose: 'implementation',
      title: '表' + n,
      items: [{ id: 'ITEM-' + n, text: '項目' + n }],
    })),
  };
  updateProjects(c, (db) => {
    db.activeProjectId = project.id;
    db.projects.push(project);
  });
  const { url } = await launch();
  const page = await reviewPage(t);
  const $ = (id) => page.locator('#' + id);
  const posts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') posts.push(new URL(request.url()).pathname);
  });
  await page.goto(url.origin+'/review?view=proposal'+url.hash);
  await $('task').waitFor();
  for (const [id, reason] of [
    [1, /案件/],
    [2, /工程/],
    [3, /手動/],
    [4, /削除|利用できません/],
  ]) {
    await $('task').selectOption(id === 3 ? linkedTask : 'TASK-' + id);
    assert.equal(await $('checklist').inputValue(), id === 4 ? '' : 'CHECKLIST-' + id);
    assert.match(await $('checklist-note').innerText(), reason);
  }
  const target = new URL(await $('settings-link').getAttribute('href'), url);
  assert.ok(target.origin === url.origin && target.hash === url.hash);
  assert.equal(target.pathname + target.search, '/inspection?taskId=TASK-4&purpose=implementation&projectId=PROJECT-1&view=tables&planId=PLAN-1');
  const entry = url.origin + '/?taskId=' + linkedTask;
  assert.equal((await fetch(entry + '&other=1')).status, 403);
  await page.goto(entry + url.hash);
  await $('task').waitFor();
  assert.equal(await $('task').inputValue(), linkedTask);
  assert.equal(await $('checklist').inputValue(), 'CHECKLIST-3');
  await page.locator('.screen-links a[href*=proposal]').click();
  await $('settings-link').click();
  await $('assignment').waitFor();
  assert.equal(await $('task').inputValue(), linkedTask);
  assert.equal(await $('purpose').inputValue(), 'implementation');
  assert.ok(new URL(page.url()).hash === url.hash);
  await page.goto(entry.slice(0, -1) + '9' + url.hash);
  await $('task-note').filter({ hasText: '選び直して' }).waitFor();
  assert.equal(await $('task').inputValue(), '');
  assert.ok(await $('task-work').isHidden());
  updateProjects(c, (db) => {
    db.projects[0].defaults = {};
  });
  await page.goto(url.origin+'/review?view=proposal'+url.hash);
  await $('checklist-note').filter({ hasText: '複数' }).waitFor();
  assert.equal(await $('checklist').inputValue(), '');
  updateProjects(c, (db) => {
    db.projects[0].checklists.splice(1);
  });
  await page.reload();
  await $('checklist-note').filter({ hasText: '自動' }).waitFor();
  assert.equal(await $('checklist').inputValue(), 'CHECKLIST-1');
  await $('task').selectOption('TASK-4');
  assert.equal(await $('checklist').inputValue(), '');
  await $('checklist').selectOption('CHECKLIST-1');
  assert.equal(await $('item').inputValue(), 'ITEM-1');
  assert.match(await $('checklist-note').innerText(), /今回のみ/);
  assert.deepEqual(posts, []);
});

test('タスク画面の実リンクから開いた手動指定の表と項目を変更案に保存する', async (t) => {
  const { repo, aux, registry: c, launch } = reviewWorkspace(t);
  const diff = patch(aux, repo, 'initial\n', 'updated\n');
  const plan = { id: 'PLAN-a', title: '登録', specIds: [] };
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects.push({
      id: db.activeProjectId,
      name: '試験案件',
      directory: repo,
      ...taskRecords(
        [],
        [
          {
            ...plan,
            steps: ['a', 'b'].map((id) => ({
              id: 'STEP-' + id,
              title: '工程' + id,
              dependsOn: [],
            })),
          },
        ],
      ),
      checklists: ['a', 'b'].map((id) => ({
        id: 'CHECK-' + id,
        title: '表' + id,
        purpose: 'implementation',
        items: [{ id: 'ITEM-' + id, text: '項目' + id }],
      })),
    });
  });
  const { url } = await launch();
  const page = await reviewPage(t);
  const $ = (id) => page.locator('#' + id);
  const tasks = url.origin + '/tasks' + url.hash;
  await page.goto(tasks);
  await $('generate').click();
  const second = page.locator('#list button').nth(1);
  await second.click();
  const taskId = readProjects(c).projects[0].tasks[1].id;
  await page.getByRole('link', { name: '実装観点表を設定する' }).click();
  await $('assignment').waitFor();
  assert.equal(await $('task').inputValue(), taskId);
  await $('table').selectOption('CHECK-b');
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/api/inspection') && r.request().method() === 'POST',
  );
  await $('assign').click();
  assert.ok((await saved).ok());
  await $('message').filter({hasText:'保存しました。'}).waitFor();
  // 保存後に再取得する添付一覧も、下の試験データ更新と同じ登録簿ロックを使う。
  await page.locator('#attachments fieldset:enabled').waitFor({ state: 'attached' });
  updateProjects(c, (db) => {
    db.projects[0].aiRules = {
      instructions: [
        {
          id: 'INSTRUCTION-1',
          taskId,
          ai: 'Codex',
          instruction: '更新',
          policy: { allowedPaths: ['note.txt'], deniedPaths: [], maxFiles: 1, maxLines: 4 },
        },
      ],
    };
  });
  await page.goto(tasks);
  await second.click();
  await $('checklists').filter({ hasText: '手動指定 ・ 表b' }).waitFor();
  await $('implement').click();
  await $('targets').waitFor();
  assert.ok(new URL(page.url()).hash === url.hash);
  assert.equal(await $('task').inputValue(), taskId);
  assert.equal(await $('checklist').inputValue(), 'CHECK-b');
  assert.equal(await $('item').inputValue(), 'ITEM-b');
  await $('targets').fill('note.txt');
  await $('analyze').click();
  await $('impact').filter({ hasText: '直接変更' }).waitFor();
  await page.locator('.screen-links a[href*=proposal]').click();
  await $('patch-file').setInputFiles(diff);
  await $('reasons').fill('処理を更新');
  await $('propose-ai').click();
  await page.locator('#ai-review input').waitFor();
  const change = readProjects(c).projects[0].records.find((row) => row.id.startsWith('CHANGE-'));
  assert.equal(change.taskId, taskId);
  assert.equal(change.checklistId, 'CHECK-b');
  assert.equal(change.checklist.id, 'CHECK-b');
  assert.equal(change.blocks[0].itemId, 'ITEM-b');
  assert.equal(git(repo, 'diff', '--cached'), '');
});
