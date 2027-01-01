import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage, taskRecords } from '../helpers/review-browser.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';

const chat = '/implementation-chat';
const plan = { id: 'PLAN-a', title: '入力チェック', specIds: [], steps: [] };
const tasks = ['先頭の別タスク', '作業中のタスク', '選び直したタスク'].map((title, i) => ({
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
  // 別の文書への移動は開始時に同期して記録する。「移動しない」ことを待ち時間なしで確かめる。
  await page.addInitScript(() => {
    globalThis.moves = [];
    globalThis.navigation.addEventListener('navigate', (event) => {
      if (!event.destination.sameDocument) globalThis.moves.push(event.destination.url);
    });
  });
  const nav = page.locator('#app-nav');
  const notice = page.locator('.move-notice');
  const state = (name) => page.locator('#app-nav[data-project-state=' + name + ']').waitFor();
  // 画面一覧を取得するまでは暫定のメニューで、リンクの移動先と数が違う。完成してから操作する。
  const listed = () =>
    page.locator('#app-nav a[href^="/settings"]').first().waitFor({ state: 'attached' });
  const open = async (path, query = ids) => {
    await page.goto(
      url.origin + path + (path.includes('?') ? '&' : '?') + new URLSearchParams(query) + url.hash,
    );
    await listed();
  };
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
  const click = async (selector) => {
    await listed();
    await page.locator(selector).first().dispatchEvent('click');
  };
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
  async function carried(path) {
    const query = await arrived(path);
    for (const [key, value] of Object.entries(ids)) assert.equal(query.get(key), value);
  }
  // 案件とタスクの確認が終わった後も、別の文書への移動が始まっていない。
  async function stayed(path) {
    await state('ready');
    const moves = await page.evaluate(async () => {
      await globalThis.document.getElementById('app-nav').selectionReady;
      await new Promise((resolve) => setTimeout(resolve));
      return globalThis.moves.length;
    });
    assert.equal(moves, 0);
    assert.equal(new URL(page.url()).pathname, path);
  }
  async function refused(path, reason) {
    await notice.filter({ hasText: reason }).waitFor();
    await stayed(path);
    assert.ok(await notice.getByRole('button', { name: 'タスク一覧で選び直す' }).isVisible());
    assert.ok(await notice.getByRole('button', { name: '再読み込み' }).isVisible());
  }
  return {
    page,
    url,
    nav,
    notice,
    state,
    open,
    hold,
    click,
    refocus,
    arrived,
    carried,
    stayed,
    refused,
  };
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
    await f.carried(to);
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
    await f.carried(to);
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
    await f.carried(to);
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

const missing = { ...ids, taskId: 'TASK-00000000-0000-4000-8000-0000000000ff' };
for (const [name, query] of [
  ['削除済み', missing],
  ['別案件', { ...ids, projectId: 'PROJECT-b', taskId: missing.taskId }],
  ['計画と不一致', { ...ids, planId: 'PLAN-other' }],
])
  test('使えないタスクの指定から移動しても先頭のタスクを開かない ' + name, async (t) => {
    const f = await fixture(t);
    for (const [from, link] of [
      ['/testing?step=results', move('chat')],
      ['/review?view=blocks', track('chat')],
      [chat, move('test')],
      ['/tasks?view=list', move('impact')],
    ]) {
      const path = from.split('?')[0];
      // 確認が終わる前と、画面に理由が出た後の両方で移動する。
      const projects = await f.hold('**/api/projects');
      await f.open(from, query);
      await projects.reached;
      await f.page.locator(link).first().waitFor({ state: 'attached' });
      await f.click(link);
      await projects.release();
      await f.refused(path, '移動していません');
      await f.notice.getByRole('button', { name: '閉じる' }).click();
      assert.ok(await f.notice.isHidden());
      await f.click(link);
      await f.refused(path, '移動していません');
    }
    await f.notice.getByRole('button', { name: 'タスク一覧で選び直す' }).click();
    await f.page.waitForURL((target) => !target.searchParams.has('taskId'));
    await f.page.locator('#list button').filter({ hasText: tasks[2].title }).click();
    await f.click(move('impact'));
    assert.equal((await f.arrived(chat, tasks[2].id)).get('taskId'), tasks[2].id);
  });

test('見つからない理由を示し、画面で選び直したタスクへ移動する', async (t) => {
  const f = await fixture(t);
  await f.open(chat, { projectId: ids.projectId, taskId: missing.taskId });
  await f.page.locator('#status').filter({ hasText: '見つかりません' }).waitFor();
  await f.click(move('test'));
  await f.refused(chat, '指定されたタスクが見つからないため');
  await f.page.locator('#task').selectOption(tasks[1].id);
  assert.ok(await f.notice.isHidden());
  await f.page.locator('#workspace').waitFor();
  await f.click(move('test'));
  await f.carried('/testing');
});

test('タスクの読込に失敗した後は先頭のタスクを開かず、再読み込みで元のタスクに戻る', async (t) => {
  const f = await fixture(t);
  for (const [from, pattern, link, to] of [
    ['/testing?step=results', '**/api/testing?*', move('chat'), chat],
    ['/review?view=blocks', '**/api/implementation', track('chat'), chat],
    [chat, '**/api/implementation', move('test'), '/testing'],
    ['/tasks?view=list', '**/api/tasks?*', move('impact'), chat],
    ['/inspection?view=tables', '**/api/inspection', track('chat'), chat],
  ]) {
    const fail = (route) => route.fulfill({ status: 500, json: { error: '取得失敗' } });
    await f.page.route(pattern, fail);
    // 表示中と同じ URL を開いても、文書を読み直させる。
    await f.page.goto('about:blank');
    await f.open(from);
    await f.state('ready');
    await f.page.locator(link).first().waitFor({ state: 'attached' });
    await f.click(link);
    await f.refused(from.split('?')[0], '確認できないため');
    await f.page.unroute(pattern, fail);
    await f.notice.getByRole('button', { name: '再読み込み' }).click();
    await f.page.waitForFunction(() => globalThis.document.querySelector('.move-notice')?.hidden);
    await f.page.locator(link).first().waitFor({ state: 'attached' });
    await f.click(link);
    await f.carried(to);
  }
});

test('待機中の戻る・進む・同じ画面の操作・履歴での離脱は、待っている移動を取り消す', async (t) => {
  const f = await fixture(t);
  const { page } = f;
  const step = () => new URL(page.url()).searchParams.get('step');
  for (const [cancel, expected] of [
    [() => page.goBack(), 'test'],
    [() => page.goForward(), 'results'],
    [() => f.click('.screen-links [data-screen=record]'), 'record'],
    // 文書ごと保持される履歴移動は自動操作のブラウザでは無効なため、離脱の通知だけを再現する。
    [
      () => page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('pagehide'))),
      'results',
    ],
  ]) {
    await f.open('/testing?step=test');
    await page.locator('#workspace').waitFor();
    await f.click('.screen-links [data-screen=results]');
    if (cancel.toString().includes('goForward')) {
      await page.goBack();
      assert.equal(step(), 'test');
    }
    const projects = await f.hold('**/api/projects');
    await f.refocus();
    await f.state('loading');
    await f.click(track('chat'));
    await f.notice.filter({ hasText: '確認しています' }).waitFor();
    await cancel();
    assert.ok(await f.notice.isHidden());
    await projects.release();
    await f.stayed('/testing');
    assert.equal(step(), expected);
  }
});

test('待機中の案件切替が失敗しても、取り消した移動を再開しない', async (t) => {
  const f = await fixture(t);
  const data = await f.hold('**/api/testing?*');
  await f.open('/testing?step=results');
  await data.reached;
  await f.state('ready');
  await f.click(move('chat'));
  await f.page.route('**/api/projects', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 500, json: { error: '切替失敗' } })
      : route.fallback(),
  );
  await f.page.locator('#app-project').selectOption('PROJECT-b');
  await f.page.locator('#app-project-status').filter({ hasText: '切り替えに失敗' }).waitFor();
  await data.release();
  await f.stayed('/testing');
});

test('実装チャットでも待機中の案内を表示し、確認後に移動する', async (t) => {
  const f = await fixture(t);
  await f.open(chat);
  await f.page.locator('#workspace').waitFor();
  const projects = await f.hold('**/api/projects');
  await f.refocus();
  await f.state('loading');
  await f.click(move('test'));
  await f.notice.filter({ hasText: '終わり次第、移動します' }).waitFor();
  assert.equal(await f.notice.getAttribute('role'), 'status');
  await projects.release();
  await f.carried('/testing');
});

test('観点表の選び直しを取得失敗時も引き継ぎ、正規の選択なしは止めない', async (t) => {
  const f = await fixture(t);
  const { page } = f;
  await f.open('/inspection?view=tables');
  await page.locator('#workspace').waitFor();
  await page.locator('#task').selectOption(tasks[2].id);
  await page.route('**/api/projects', (route) => route.abort(), { times: 1 });
  await f.refocus();
  await f.state('error');
  await f.click(track('chat'));
  assert.equal((await f.arrived(chat, tasks[2].id)).get('taskId'), tasks[2].id);

  // 「表のみ管理」と新規タスクは、タスクを選ばない正規の状態。従来どおり初期選択で開く。
  await f.open('/inspection?view=tables');
  await page.locator('#workspace').waitFor();
  await page.locator('#task').selectOption('');
  await f.click(track('chat'));
  assert.ok(!(await f.arrived(chat, tasks[0].id)).has('taskId'));
  await f.open('/tasks?view=list');
  await page.locator('#list button[aria-current=true]').waitFor();
  await page.locator('#add').click();
  await f.click(track('chat'));
  assert.ok(!(await f.arrived(chat, tasks[0].id)).has('taskId'));
});

// 新しいタブは共通ナビの移動処理を通らない。ブラウザが実際に開いたページで確かめる。
const ways = {
  'Ctrl+クリック': (page, link) => opened(page, () => link.click({ modifiers: ['Control'] })),
  中クリック: (page, link) => opened(page, () => link.click({ button: 'middle' })),
  'Ctrl+Enter': (page, link) => opened(page, () => link.press('Control+Enter')),
  // ブラウザのメニューは操作できないため、右クリック後にブラウザが使うリンク先を開く。
  右クリック: async (page, link) => {
    await link.click({ button: 'right' });
    const href = await link.evaluate((el) => el.href);
    return opened(page, () => page.evaluate((target) => void globalThis.open(target), href));
  },
};
async function opened(page, action) {
  const [tab] = await Promise.all([page.context().waitForEvent('page'), action()]);
  return tab;
}
async function tabTask(tab, path) {
  tab.setDefaultTimeout(10000);
  await tab.waitForURL((target) => target.pathname === path);
  if (path === '/tasks') {
    const selected = tab.locator('#list button[aria-current=true]');
    await selected.waitFor();
    return selected.getAttribute('value');
  }
  await tab.locator('#workspace:visible').waitFor();
  return path === '/testing'
    ? tab.locator('#workspace').getAttribute('data-task-id')
    : tab.locator('#task').inputValue();
}
const newTabs = [
  ['/testing?step=results', move('chat'), chat],
  [chat, move('test'), '/testing'],
  [chat + '?step=impact', move('tasks'), '/tasks'],
  ['/review?view=blocks', move('chat'), chat],
  ['/tasks?view=list', move('impact'), chat],
];

for (const [name, way] of Object.entries(ways))
  test('新しいタブでも作業中のタスクを開く ' + name, async (t) => {
    const f = await fixture(t);
    for (const [from, link, to] of newTabs) {
      await f.page.goto('about:blank');
      await f.open(from);
      await f.page.locator(from.startsWith('/review') ? '#impl-work' : '#workspace').waitFor();
      const tab = await way(f.page, f.page.locator(link));
      assert.equal(await tabTask(tab, to), ids.taskId);
      assert.ok(new URL(tab.url()).hash === f.url.hash);
      await tab.close();
      // 元の画面は移動せず、通常の移動も続けて使える。
      await f.stayed(from.split('?')[0]);
      await f.click(link);
      await f.carried(to);
    }
  });

test('確認中と使えない指定でも、新しいタブで別のタスクを黙って開かない', async (t) => {
  const f = await fixture(t);
  const { page } = f;
  const open = ways['Ctrl+クリック'];

  // 開いた直後。元の画面の確認を待たず、開いた先で照合する。
  let projects = await f.hold('**/api/projects');
  await f.open('/testing?step=results');
  await projects.reached;
  let tab = await open(page, page.locator(move('chat')));
  assert.equal(await tabTask(tab, chat), ids.taskId);
  await tab.close();
  await projects.release();

  // URL に出ない選択も、再確認中に失わない。
  await f.open('/ai-rules.html?view=compose', {});
  await page.locator('#workspace').waitFor();
  await page.locator('#task').selectOption(tasks[2].id);
  projects = await f.hold('**/api/projects');
  await f.refocus();
  await f.state('loading');
  await page.locator('#app-nav').getByRole('button', { name: '2 実装', exact: true }).click();
  tab = await open(page, page.locator(track('chat')));
  assert.equal(await tabTask(tab, chat), tasks[2].id);
  await tab.close();
  await projects.release();

  // 使えない指定は開いた先で理由と選び直しを示す。
  for (const [from, link, to] of newTabs) {
    await page.goto('about:blank');
    await f.open(from, missing);
    await f.notice.filter({ hasText: '指定されたタスク' }).waitFor();
    tab = await open(page, page.locator(link));
    tab.setDefaultTimeout(10000);
    await tab.waitForURL((target) => target.pathname === to);
    await tab.locator('.move-notice').filter({ hasText: '指定されたタスク' }).waitFor();
    assert.ok(await tab.locator('#workspace').isHidden());
    await tab.getByRole('button', { name: 'タスク一覧で選び直す' }).click();
    await tab.waitForURL((target) => target.pathname === '/tasks');
    await tab.locator('#list button[aria-current=true]').waitFor();
    assert.ok(!new URL(tab.url()).searchParams.has('taskId'));
    await tab.close();
  }
});

test('新しいタブで開いた後に選び直しても、古いタスクの指定をリンクに残さない', async (t) => {
  const f = await fixture(t);
  const { page } = f;
  const link = page.locator(move('impact'));
  const open = ways['Ctrl+クリック'];
  await f.open('/tasks?view=list');
  await page.locator('#workspace').waitFor();
  let tab = await open(page, link);
  assert.equal(await tabTask(tab, chat), tasks[1].id);
  await tab.close();
  await page.locator('#list button').filter({ hasText: tasks[2].title }).click();
  tab = await open(page, link);
  assert.equal(await tabTask(tab, chat), tasks[2].id);
  await tab.close();
  // 新規タスクはタスクを選ばない正規の状態。従来どおり指定を付けない。
  await page.locator('#add').click();
  tab = await open(page, link);
  await tabTask(tab, chat);
  assert.ok(!new URL(tab.url()).searchParams.has('taskId'));
});

test('テスト画面で使えない指定の理由が出た後、タブを押しても先頭のタスクを開かない', async (t) => {
  const f = await fixture(t);
  const { page } = f;
  await f.open('/testing?step=test', missing);
  await page.locator('#status').filter({ hasText: 'リンク先' }).waitFor();
  for (const key of ['record', 'results']) {
    await page.locator('.screen-links [data-screen=' + key + ']').click();
    await page.waitForURL((target) => target.searchParams.get('step') === key);
    assert.match(await page.locator('#status').textContent(), /リンク先/);
    assert.ok(await page.locator('#workspace').isHidden());
    assert.ok(await f.notice.isVisible());
  }
  await f.click(move('chat'));
  await f.refused('/testing', '移動していません');
});

test('読込が復旧したら中止の案内を消し、復旧しない間は残す', async (t) => {
  const f = await fixture(t);
  const { page } = f;
  for (const [from, pattern, link, recover] of [
    ['/testing?step=results', '**/api/testing?*', move('chat'), () => f.refocus()],
    [
      '/testing?step=results',
      '**/api/testing?*',
      move('chat'),
      () => page.locator('#reload').click(),
    ],
    [chat, '**/api/implementation', move('test'), () => page.locator('#reload').click()],
  ]) {
    const fail = (route) => route.fulfill({ status: 500, json: { error: '取得失敗' } });
    await page.route(pattern, fail);
    await page.goto('about:blank');
    await f.open(from);
    await f.state('ready');
    await f.click(link);
    await f.refused(from.split('?')[0], '移動していません');
    // 復旧しない再確認では案内を作り直さず、押しかけたボタンを失わない。
    const button = await f.notice.getByRole('button', { name: '再読み込み' }).elementHandle();
    await f.refocus();
    await f.stayed(from.split('?')[0]);
    assert.ok(await button.evaluate((el) => el.isConnected));
    assert.ok(await f.notice.isVisible());
    await page.unroute(pattern, fail);
    await recover();
    await page.locator('#workspace').waitFor();
    await f.notice.waitFor({ state: 'hidden' });
  }
});

test('案内は狭い画面と文字の拡大でも前後移動とフッターに重ならない', async (t) => {
  const f = await fixture(t);
  const { page } = f;
  for (const [width, height, font] of [
    [1366, 700, 16],
    [1366, 700, 32],
    [320, 700, 16],
    [320, 700, 32],
    // 1280x1024 を 400% に拡大したときの表示領域。
    [320, 256, 16],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto('about:blank');
    await f.open('/testing?step=results', missing);
    // 画面の CSP を緩めず、要素のスタイルだけを変える。
    await page.evaluate((size) => {
      for (const el of globalThis.document.querySelectorAll(':root, .directions, #app-footer'))
        el.style.setProperty('font-size', size + 'px', 'important');
    }, font);
    await page.locator('#status').filter({ hasText: 'リンク先' }).waitFor();
    await f.click(move('chat'));
    await f.refused('/testing', '移動していません');
    // 画面の途中では下端に見え、末尾では移動欄の上に収まる。
    await page.evaluate(() => globalThis.scrollTo(0, 0));
    assert.ok(
      await f.notice.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= globalThis.innerHeight;
      }),
    );
    for (const link of await page.locator('.directions a, #app-footer :is(a, button)').all()) {
      await link.scrollIntoViewIfNeeded();
      assert.ok(
        await link.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const note = el.ownerDocument.querySelector('.move-notice').getBoundingClientRect();
          return note.bottom <= box.top || box.bottom <= note.top;
        }),
      );
    }
    assert.ok(
      await f.notice.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return (
          el.scrollWidth <= el.clientWidth && box.left >= 0 && box.right <= globalThis.innerWidth
        );
      }),
    );
  }
});

test('保存結果の確認中に別ウィンドウから戻っても、使えないタスクの案内を出さない', async (t) => {
  const f = await fixture(t);
  const { page } = f;
  await f.open('/tasks?view=list');
  await page.locator('#workspace').waitFor();
  // 保存は届いたが応答を失った状態。再送せず、一覧で結果を確認する。
  await page.route('**/api/tasks', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fetch();
    await route.abort();
  });
  await page.locator('#title').fill('名前を変えたタスク');
  await page.locator('#save').click();
  await page.locator('#confirm-result').waitFor();
  for (let i = 0; i < 2; i++) {
    await f.refocus();
    await f.stayed('/tasks');
    await page.locator('#confirm-result').waitFor();
    assert.ok(await f.notice.isHidden());
  }
  await page.locator('#confirm-result').click();
  await page.locator('#workspace').waitFor();
  assert.ok(await f.notice.isHidden());
  await f.click(track('test'));
  await f.carried('/testing');
});

const pickers = ['/inspection?view=tables', '/ai-rules.html?view=compose'];
for (const [name, query, reason] of [
  ['削除済み', missing, '見つかりません'],
  ['計画と不一致', { ...ids, planId: 'PLAN-other' }, '見つかりません'],
  ['別案件', { ...ids, projectId: 'PROJECT-b' }, '指定されたタスク'],
  ['ID の重複', [...Object.entries(ids), ['taskId', tasks[0].id]], '見つかりません'],
])
  test('観点表と AI指示・規約は使えないタスクの指定に理由を示す ' + name, async (t) => {
    const f = await fixture(t);
    const { page } = f;
    for (const from of pickers) {
      const path = from.split('?')[0];
      await page.goto('about:blank');
      await f.open(from, query);
      await f.notice.filter({ hasText: reason }).waitFor();
      await f.stayed(path);
      // 別ウィンドウから戻っても、先頭のタスクを選ばず理由を残す。
      await f.refocus();
      await f.stayed(path);
      assert.ok(await f.notice.isVisible());
      for (const link of [track('tasks'), track('chat')]) {
        await f.click(link);
        await f.refused(path, '移動していません');
      }
      const tab = await ways['Ctrl+クリック'](page, page.locator(track('tasks')));
      await tab.locator('.move-notice').filter({ hasText: '指定されたタスク' }).waitFor();
      assert.ok(await tab.locator('#workspace').isHidden());
      await tab.close();
    }
  });

test('AI指示・規約で選び直したタスクを再読み込みと移動に使い、案件の切替で外す', async (t) => {
  const f = await fixture(t);
  const { page } = f;
  await f.open('/ai-rules.html?view=compose', missing);
  await f.notice.filter({ hasText: '見つかりません' }).waitFor();
  assert.ok(await page.locator('#compose').isHidden());
  await page.locator('#task').selectOption(tasks[2].id);
  assert.ok(await f.notice.isHidden());
  await page
    .locator('#history')
    .filter({ hasText: 'このタスクの記録はありません' })
    .waitFor({ state: 'attached' });
  await page.reload();
  await f.state('ready');
  await page.locator('#workspace').waitFor();
  assert.equal(await page.locator('#task').inputValue(), tasks[2].id);
  await f.click(track('tasks'));
  await f.arrived('/tasks', tasks[2].id);
  await f.open('/ai-rules.html?view=compose');
  await page.locator('#workspace').waitFor();
  await page.locator('#app-project').selectOption('PROJECT-b');
  await page.waitForURL((target) => !target.searchParams.has('projectId'));
  for (const key of Object.keys(ids)) assert.ok(!new URL(page.url()).searchParams.has(key));
});

test('計画を決められないタスクからタスク確認へは、別のタスクを開かず理由を示す', async (t) => {
  const f = await fixture(t);
  const { page } = f;
  // 計画の情報がない応答を返す。古い記録から登録したタスクと同じ状態になる。
  for (const [pattern, from] of [
    ['**/api/inspection', pickers[0]],
    ['**/api/ai-rules', pickers[1]],
  ]) {
    await page.route(pattern, async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      for (const row of json.taskSettings ?? json.tasks) delete row.planId;
      await route.fulfill({ response, json });
    });
    await page.goto('about:blank');
    await f.open(from, { projectId: ids.projectId, taskId: ids.taskId });
    await page.locator('#workspace').waitFor();
    await f.click(track('tasks'));
    await f.notice.filter({ hasText: '計画を確認できないため、移動していません' }).waitFor();
    await f.stayed(from.split('?')[0]);
    const tab = await ways['Ctrl+クリック'](page, page.locator(track('tasks')));
    await tab.locator('.move-notice').filter({ hasText: '指定されたタスク' }).waitFor();
    assert.ok(await tab.locator('#workspace').isHidden());
    await tab.close();
    // 計画を必要としない移動先には、同じタスクを引き継ぐ。
    await f.click(track('chat'));
    await f.arrived(chat);
    await page.unroute(pattern);
  }
});

test('AI指示・規約の読込中に別のウィンドウへ離れても、戻った後に指定したタスクを開く', async (t) => {
  const f = await fixture(t);
  const { page } = f;
  const data = await f.hold('**/api/ai-rules');
  await f.open('/ai-rules.html?view=compose');
  await data.reached;
  await f.state('ready');
  await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('blur')));
  const response = page.waitForResponse('**/api/ai-rules');
  await data.release();
  await response;
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
  assert.ok(await f.notice.isHidden());
  await f.refocus();
  await page.locator('#workspace').waitFor();
  assert.equal(await page.locator('#task').inputValue(), ids.taskId);
  assert.ok(await f.notice.isHidden());
});

test('計画だけを指定したタスク一覧へのリンクは、選択中のタスクで上書きしない', async (t) => {
  const f = await fixture(t);
  const { page } = f;
  for (const from of [chat, ...pickers]) {
    await f.open(from);
    await page.locator('#workspace').waitFor();
    // 観点表と規約の保存後に出る「タスク一覧を開く」と同じ指定。
    await page.evaluate(
      (query) => {
        const link = globalThis.document.createElement('a');
        link.id = 'plan-link';
        link.textContent = 'タスク一覧を開く';
        link.href = '/tasks?' + query + globalThis.location.hash;
        globalThis.document.querySelector('main').prepend(link);
      },
      new URLSearchParams({ projectId: ids.projectId, planId: plan.id }).toString(),
    );
    const link = page.locator('#plan-link');
    const tab = await ways['Ctrl+クリック'](page, link);
    assert.equal(await tabTask(tab, '/tasks'), tasks[0].id);
    await tab.close();
    await link.click();
    assert.ok(!(await f.arrived('/tasks', tasks[0].id)).has('taskId'));
  }
});
