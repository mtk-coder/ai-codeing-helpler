import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage, taskRecords } from '../helpers/review-browser.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';

const chat = '/implementation-chat';
const plan = { id: 'PLAN-a', title: '入力チェック', specIds: [], steps: [] };
const tasks = ['先頭の別タスク', '作業中のタスク'].map((title, i) => ({
  id: 'TASK-00000000-0000-4000-8000-00000000000' + i,
  title,
  planId: plan.id,
  specIds: [],
  dependsOn: [],
  status: 'pending',
  stepId: null,
}));
const ids = { projectId: 'PROJECT-a', planId: plan.id, taskId: tasks[1].id };

async function fixture(t) {
  const { repo, aux, registry, launch } = reviewWorkspace(t);
  updateProjects(registry, (db) => {
    db.activeProjectId = ids.projectId;
    db.projects.push(
      { id: ids.projectId, name: '案件甲', directory: repo, ...taskRecords(tasks, [plan]) },
      { id: 'PROJECT-b', name: '案件乙', directory: aux, ...taskRecords([], [plan]) },
    );
  });
  const { url } = await launch();
  const page = await reviewPage(t, { viewport: { width: 1366, height: 820 } });
  page.setDefaultTimeout(10000);
  const nav = page.locator('#app-nav');
  const state = (name) => page.locator('#app-nav[data-project-state=' + name + ']').waitFor();
  const open = (path, query = ids) =>
    page.goto(
      url.origin + path + (path.includes('?') ? '&' : '?') + new URLSearchParams(query) + url.hash,
    );
  // 応答を止め、release まで返さない。時間ではなく順序で「確認中の移動」を作る。
  async function hold(pattern) {
    const gate = Promise.withResolvers();
    const reached = Promise.withResolvers();
    const handler = async (route) => {
      reached.resolve();
      await gate.promise;
      await route.continue().catch(() => {});
    };
    await page.route(pattern, handler);
    return {
      reached: reached.promise,
      release: async () => {
        await page.unroute(pattern, handler);
        gate.resolve();
      },
    };
  }
  // 別の段階のリンクは畳まれているため、表示位置に依存しないクリックを送る。
  const click = (selector) => page.locator(selector).first().dispatchEvent('click');
  const refocus = () =>
    page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
  async function arrived(path, taskId = ids.taskId) {
    await page.waitForURL((target) => target.pathname === path);
    const at = {
      '/tasks': '#list button[aria-current=true]',
      [chat]: '#workspace:visible',
      '/review': '#impl-work:visible',
      '/testing': '#workspace:visible',
    }[path];
    await page.locator(at).waitFor();
    const target = new URL(page.url());
    assert.ok(target.hash === url.hash);
    if (path === '/tasks') assert.equal(await page.locator(at).getAttribute('value'), taskId);
    else if (path !== '/testing') assert.equal(await page.locator('#task').inputValue(), taskId);
    return target.searchParams;
  }
  // 観点表は計画を扱わないため、案件とタスクだけを渡す。
  async function carried(path, from) {
    const query = await arrived(path);
    const planId = from?.startsWith('/inspection') ? null : ids.planId;
    for (const [key, value] of Object.entries({ ...ids, planId }))
      assert.equal(query.get(key), value);
  }
  return { page, url, nav, state, open, hold, click, refocus, arrived, carried };
}

const track = (key) => '.track [data-step=' + key + ']';
const move = (key) => '.directions .move[data-step=' + key + ']';
// 直接移動、前後移動、フッターのどれも、同じ確認を経て移動する。
const moves = [
  ['/testing?step=results', '#workspace:visible', move('chat'), chat],
  ['/testing?step=test', '#workspace:visible', track('tasks'), '/tasks'],
  [chat, '#workspace:visible', move('test'), '/testing'],
  [chat + '?step=impact', '#workspace:visible', move('tasks'), '/tasks'],
  ['/review?view=blocks', '#impl-work:visible', track('chat'), chat],
  ['/tasks?view=list', '#list button[aria-current=true]', move('impact'), chat],
  ['/tasks?view=list', '#list button[aria-current=true]', track('test'), '/testing'],
  ['/inspection?view=tables', '#workspace:visible', track('chat'), chat],
];

test('案件の再確認中に移動しても作業中のタスクを開く', async (t) => {
  const f = await fixture(t);
  for (const [from, shown, link, to] of moves) {
    await f.open(from);
    await f.page.locator(shown).waitFor();
    await f.state('ready');
    const projects = await f.hold('**/api/projects');
    // 別のウィンドウから戻るクリックでは、focus の直後に click が届く。
    await f.refocus();
    await f.state('loading');
    await f.click(link);
    await projects.release();
    await f.carried(to, from);
  }
});

test('画面を開いた直後、案件の確認前に移動しても指定したタスクを開く', async (t) => {
  const f = await fixture(t);
  for (const [from, , link, to] of moves) {
    const projects = await f.hold('**/api/projects');
    await f.open(from);
    await projects.reached;
    await f.page.locator(link).first().waitFor({ state: 'attached' });
    await f.click(link);
    await projects.release();
    await f.carried(to, from);
  }
});

test('案件の確認後、タスクの読込中に移動しても指定したタスクを開く', async (t) => {
  const f = await fixture(t);
  const sources = {
    '/testing': '**/api/testing?*',
    [chat]: '**/api/implementation',
    '/review': '**/api/implementation',
    '/tasks': '**/api/tasks?*',
    '/inspection': '**/api/inspection',
  };
  for (const [from, , link, to] of moves) {
    const data = await f.hold(sources[from.split('?')[0]]);
    await f.open(from);
    await data.reached;
    await f.state('ready');
    await f.page.locator(link).first().waitFor({ state: 'attached' });
    await f.click(link);
    await data.release();
    await f.carried(to, from);
  }
});

test('確認中の移動は最後の操作だけを有効にし、タスクなしと案件切替を維持する', async (t) => {
  const f = await fixture(t);
  const { page } = f;

  // 確認中に別の移動先を選び直した場合は、後の操作だけに従う。
  await f.open('/testing?step=results');
  await page.locator('#workspace').waitFor();
  let projects = await f.hold('**/api/projects');
  await f.refocus();
  await f.state('loading');
  await f.click(move('chat'));
  await f.click(track('tasks'));
  await projects.release();
  await f.carried('/tasks');

  // タスクを指定していない移動には、URL の指定を補わない。
  projects = await f.hold('**/api/projects');
  await f.open('/testing?step=results', {});
  await projects.reached;
  await page.locator(move('chat')).waitFor({ state: 'attached' });
  await f.click(move('chat'));
  await projects.release();
  assert.ok(!(await f.arrived(chat, tasks[0].id)).has('taskId'));

  // 案件を取得できない場合も、別のタスクを開かず URL の指定を移動先で照合する。
  await f.open('/testing?step=results');
  await page.locator('#workspace').waitFor();
  await page.route('**/api/projects', (route) => route.abort(), { times: 1 });
  await f.refocus();
  await f.state('error');
  await f.click(move('chat'));
  await f.carried(chat);

  // 移動の待機中に案件を切り替えたら、前の案件のタスクへは移動しない。
  const data = await f.hold('**/api/testing?*');
  await f.open('/testing?step=results');
  await data.reached;
  await f.state('ready');
  await f.click(move('chat'));
  await page.locator('#app-project').selectOption('PROJECT-b');
  await page.waitForURL((target) => !target.searchParams.has('projectId'));
  await data.release();
  await page.locator('#project').filter({ hasText: '案件乙' }).waitFor();
  const target = new URL(page.url());
  assert.equal(target.pathname, '/testing');
  for (const key of Object.keys(ids)) assert.ok(!target.searchParams.has(key));
});
