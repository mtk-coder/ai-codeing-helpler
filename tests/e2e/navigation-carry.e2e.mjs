import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage, taskRecords } from '../helpers/review-browser.mjs';
import { availablePages } from '../../app/server/web.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';

const chat = '/implementation-chat';
// 作業中のタスクは2つ目の計画に置き、先頭の計画やタスクで補う誤りを見分ける。
const plans = ['先頭の計画', '作業中の計画'].map((title, i) => ({
  id: 'PLAN-' + i,
  title,
  specIds: [],
  steps: [],
}));
const tasks = ['先頭の別タスク', '作業中のタスク', '別に選ぶタスク'].map((title, i) => ({
  id: 'TASK-00000000-0000-4000-8000-00000000000' + i,
  title,
  planId: plans[Math.min(i, 1)].id,
  specIds: [],
  dependsOn: [],
  status: 'pending',
  stepId: null,
}));
const other = {
  ...tasks[0],
  id: 'TASK-00000000-0000-4000-8000-00000000000b',
  title: '別案件のタスク',
};
const [first, working, second] = tasks.map((task) => task.id);
const ids = { projectId: 'PROJECT-a', planId: plans[1].id, taskId: working };
const holders = {
  '/tasks': '#list button[aria-current=true]',
  [chat]: '#workspace:visible',
  '/review': '#impl-work:visible',
  '/testing': '#workspace:visible',
  '/inspection': '#workspace:visible',
  '/ai-rules.html': '#workspace:visible',
};
const passing = availablePages().filter((path) => !holders[path]);

async function fixture(t) {
  const { repo, aux, registry, launch } = reviewWorkspace(t);
  updateProjects(registry, (db) => {
    db.activeProjectId = ids.projectId;
    db.projects.push(
      { id: ids.projectId, name: '案件甲', directory: repo, ...taskRecords(tasks, plans) },
      { id: 'PROJECT-b', name: '案件乙', directory: aux, ...taskRecords([other], plans) },
    );
  });
  const { url } = await launch();
  const page = await reviewPage(t, { viewport: { width: 1366, height: 820 } });
  page.setDefaultTimeout(10000);
  // query は、同じ名前を重ねられるよう組の配列でも渡せる。
  const open = (path, query = {}) =>
    page.goto(
      url.origin +
        path +
        (Object.keys(query).length ? '?' + new URLSearchParams(query) : '') +
        url.hash,
    );
  return { page, url, registry, open };
}

async function settled(page, path) {
  page.setDefaultTimeout(10000);
  await page.waitForURL((target) => target.pathname === path);
  await page.locator('#app-nav[data-project-state=ready]').waitFor();
  await page.locator('#app-nav a[href^="/settings"]').first().waitFor({ state: 'attached' });
  await page.evaluate(() => globalThis.document.getElementById('app-nav').selectionReady);
}
// 表示中のタスク。選択がなければ空文字を返す。
async function shown(page, path) {
  await settled(page, path);
  if (path === '/tasks') return page.locator(holders[path]).getAttribute('value');
  await page.locator(holders[path]).waitFor();
  if (path === '/testing')
    return page.locator('#workspace').evaluate((el) => el.dataset.taskId ?? '');
  return page.locator('#task').inputValue();
}
// 共通ナビのリンクを押す。共通ナビにない移動先は、本文に置いたリンクで同じ処理を通す。
async function press(page, path, ctrlKey = false) {
  const opened = ctrlKey && page.context().waitForEvent('page');
  await page.evaluate(
    ([to, ctrlKey]) => {
      const { document, location, MouseEvent } = globalThis;
      let link = [...document.querySelectorAll('#app-nav a')].find((a) => a.pathname === to);
      if (!link) {
        link = Object.assign(document.createElement('a'), { href: to + location.hash });
        document.querySelector('main').append(link);
      }
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey }));
    },
    [path, ctrlKey],
  );
  return opened ? await opened : page;
}
async function go(page, path, ctrlKey) {
  const target = await press(page, path, ctrlKey);
  await settled(target, path);
  return target;
}
const notice = (page) => page.locator('.move-notice');
const named = (page) =>
  [...new URL(page.url()).searchParams.keys()].filter((key) => /taskId$/i.test(key)).length;
// 指定したタスクを使えない。理由を示し、別のタスクを選ばない。
async function missing(page, path) {
  await settled(page, path);
  await notice(page).filter({ hasText: '指定されたタスク' }).waitFor();
  assert.ok(await notice(page).getByRole('button', { name: 'タスク一覧で選び直す' }).isVisible());
  const chosen = await page.evaluate(
    () =>
      globalThis.document.querySelector('#list button[aria-current=true]')?.value ??
      globalThis.document.getElementById('task')?.value ??
      globalThis.document.getElementById('workspace')?.dataset.taskId ??
      '',
  );
  assert.equal(chosen, '');
}
const change = (registry, edit) =>
  updateProjects(registry, (db) =>
    edit(
      db.projects.find((p) => p.id === ids.projectId),
      db,
    ),
  );
// 応答を止め、release まで返さない。時間ではなく順序で「案件の確認中」を作る。
async function hold(page) {
  const gate = Promise.withResolvers();
  const reached = Promise.withResolvers();
  const handler = async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    reached.resolve();
    await gate.promise;
    await route.continue().catch(() => {});
  };
  await page.route('**/api/projects', handler);
  return {
    reached: reached.promise,
    release: async () => {
      await page.unroute('**/api/projects', handler);
      gate.resolve();
    },
  };
}
const refocus = (page) =>
  page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));

for (const ctrlKey of [false, true])
  test(
    'タスクを選ばない画面を1つはさんでも作業中のタスクを開く ' +
      (ctrlKey ? '新しいタブ' : 'クリック'),
    async (t) => {
      const { page, url, open } = await fixture(t);
      const paths = Object.keys(holders);
      const failures = [];
      for (const [i, via] of passing.entries()) {
        const from = paths[i % paths.length];
        const to = paths[(i + 1 + Number(ctrlKey)) % paths.length];
        await open(from, ids);
        assert.equal(await shown(page, from), working);
        const middle = await go(page, via, ctrlKey);
        await middle.reload();
        await settled(middle, via);
        const target = await press(middle, to, ctrlKey);
        const task = await shown(target, to);
        const query = new URL(target.url()).searchParams;
        if (
          task !== working ||
          Object.entries(ids).some(([key, value]) => query.get(key) !== value) ||
          [...query.keys()].some((key) => key.startsWith('work')) ||
          new URL(target.url()).hash !== url.hash
        ) {
          failures.push(from + ' → ' + via + ' → ' + to);
          t.diagnostic('タスクが変わる: ' + failures.at(-1));
        }
        for (const tab of new Set([target, middle])) if (tab !== page) await tab.close();
      }
      assert.deepEqual(failures, []);
    },
  );

test('続けて全画面を経由し、戻る・進む・再読み込みをしても作業中のタスクを開く', async (t) => {
  const { page, open } = await fixture(t);
  await open(chat, ids);
  assert.equal(await shown(page, chat), working);
  for (const path of passing) await go(page, path);
  await press(page, '/review');
  assert.equal(await shown(page, '/review'), working);
  for (const path of passing.toReversed()) {
    await page.goBack();
    await settled(page, path);
  }
  await page.goBack();
  assert.equal(await shown(page, chat), working);
  await page.goForward();
  await settled(page, passing[0]);
  await page.reload();
  await settled(page, passing[0]);
  await press(page, '/testing');
  assert.equal(await shown(page, '/testing'), working);
});

test('中クリックで開いた画面を経由しても作業中のタスクを開く', async (t) => {
  const { page, open } = await fixture(t);
  await open(chat, ids);
  await shown(page, chat);
  const middle = async (from, selector) => {
    const [tab] = await Promise.all([
      from.context().waitForEvent('page'),
      from.locator(selector).filter({ visible: true }).first().click({ button: 'middle' }),
    ]);
    return tab;
  };
  const settings = await middle(page, 'a[href^="/settings"]');
  await settled(settings, '/settings');
  const tasks = await middle(settings, 'a[href^="/tasks"]');
  assert.equal(await shown(tasks, '/tasks'), working);
});

test('選び直したタスクを引き継ぎ、別のタブの選択と混ざらない', async (t) => {
  const { page, open } = await fixture(t);
  await open(chat, ids);
  await shown(page, chat);
  const tab = await press(page, chat, true);
  assert.equal(await shown(tab, chat), working);
  await tab.locator('#task').selectOption(second);
  await go(page, '/settings');
  await go(tab, '/settings');
  await go(page, '/knowledge');
  for (const [target, task] of [
    [page, working],
    [tab, second],
  ]) {
    await press(target, '/review');
    assert.equal(await shown(target, '/review'), task);
  }
});

test('案件を切り替えたら前の案件のタスクを持ち越さない', async (t) => {
  const { page, open } = await fixture(t);
  const start = async () => {
    await open(chat, ids);
    await shown(page, chat);
    await go(page, '/knowledge');
    await go(page, '/settings');
    assert.equal(named(page), 1);
  };
  const dropped = async (path) => {
    await page.waitForFunction(
      () =>
        globalThis.document.querySelector('#app-nav[data-project-state=ready]') &&
        globalThis.document.getElementById('app-project').value === 'PROJECT-b' &&
        !globalThis.location.search.includes('work'),
    );
    await settled(page, path);
    await press(page, chat);
    assert.equal(await shown(page, chat), other.id);
    assert.ok(await notice(page).isHidden());
  };
  await start();
  // 切り替えた直後の確認が終わる前から、前の案件の指定を外しておく。
  const projects = await hold(page);
  await page.locator('#app-project').selectOption('PROJECT-b');
  await projects.reached;
  assert.equal(named(page), 0);
  await projects.release();
  await dropped('/settings');
  // 切り替える前の履歴に戻っても、前の案件のタスクを渡さない。
  await page.goBack();
  await settled(page, '/settings');
  await page.goBack();
  await dropped('/knowledge');

  await page.locator('#app-project').selectOption(ids.projectId);
  await page.locator('#app-project:enabled').waitFor();
  await page.waitForFunction(
    (id) => globalThis.document.getElementById('app-nav').dataset.activeProjectId === id,
    ids.projectId,
  );
  await start();
  // 同じ画面内の切替で積んだ履歴は、文書を読み直さずに戻る。そこでも前の案件の指定を外す。
  await page.evaluate(() => {
    const { document, CustomEvent } = globalThis;
    document.dispatchEvent(new CustomEvent('ach:workflow', { detail: 'tools' }));
  });
  assert.equal(named(page), 1);
  await page.locator('#app-project').selectOption('PROJECT-b');
  await page.waitForFunction(
    () => globalThis.document.getElementById('app-nav').dataset.activeProjectId === 'PROJECT-b',
  );
  await settled(page, '/settings');
  await page.evaluate(() => (globalThis.kept = true));
  await page.goBack();
  assert.ok(await page.evaluate(() => globalThis.kept));
  await dropped('/settings');

  await page.locator('#app-project').selectOption(ids.projectId);
  await page.waitForFunction(
    (id) => globalThis.document.getElementById('app-nav').dataset.activeProjectId === id,
    ids.projectId,
  );
  await start();
  const tab = await go(page, '/projects', true);
  await tab.locator('#app-project').selectOption('PROJECT-b');
  await dropped('/settings');
});

test('経由中にタスクが使えなくなったら、別のタスクを選ばず理由を示す', async (t) => {
  const { page, registry, open } = await fixture(t);
  await open(chat, ids);
  await shown(page, chat);
  await go(page, '/settings');
  const settings = page.url();
  // 完了したタスクは、これまでどおり開ける。
  change(registry, (project) => (project.tasks.find((x) => x.id === working).status = 'done'));
  await press(page, chat);
  assert.equal(await shown(page, chat), working);
  change(registry, (project) => {
    for (const key of ['tasks', 'records'])
      project[key] = project[key].filter((row) => row.id !== working);
    project.links = project.links.filter((row) => row.toId !== working);
  });
  for (const path of Object.keys(holders))
    for (const ctrlKey of [false, true]) {
      await page.goto('about:blank');
      await page.goto(settings);
      await settled(page, '/settings');
      const target = await press(page, path, ctrlKey);
      await missing(target, path);
      if (target !== page) {
        await target.close();
        continue;
      }
      // 理由が出た画面からもう一度経由しても、先頭のタスクに置き換えない。
      await go(page, '/knowledge');
      await press(page, chat);
      await missing(page, chat);
    }
});

test('あいまいな指定を経由で有効にせず、案件を省いた指定は作業中の案件で使う', async (t) => {
  const { page, open } = await fixture(t);
  for (const given of [[working, second], ['']]) {
    await page.goto('about:blank');
    await open(chat, [
      ['projectId', ids.projectId],
      ['planId', ids.planId],
      ...given.map((id) => ['taskId', id]),
    ]);
    await missing(page, chat);
    await go(page, '/settings');
    await press(page, chat);
    await missing(page, chat);
  }
  await open('/settings', { workPlanId: ids.planId, workTaskId: working });
  await settled(page, '/settings');
  await press(page, '/tasks');
  assert.equal(await shown(page, '/tasks'), working);
});

test('リンクで明示したタスクは、持ち運んでいるタスクより優先する', async (t) => {
  const { page, open } = await fixture(t);
  await open(chat, ids);
  await shown(page, chat);
  await go(page, '/');
  const item = page.locator('main a[href^="/tasks?"][href*="' + first + '"]').first();
  await item.waitFor({ state: 'attached' });
  await item.dispatchEvent('click');
  assert.equal(await shown(page, '/tasks'), first);
  // 明示して開いたタスクが、次の作業中のタスクになる。
  await go(page, '/design');
  await press(page, chat);
  assert.equal(await shown(page, chat), first);
});

test('ダッシュボードのボタンと一覧の計画指定でも、対象を取り違えない', async (t) => {
  const { page, open } = await fixture(t);
  await open(chat, ids);
  await shown(page, chat);
  // CLI の工程が承認待ちのときだけ、ダッシュボードにボタンが出る。
  const plan = { steps: [{ status: 'proposed', title: '承認待ちの工程' }] };
  await page.route('**/api/state', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), plan } });
  });
  await go(page, '/');
  const button = page.locator('[data-target=review-label]').first();
  await button.waitFor();
  await page.unroute('**/api/state');
  await button.click();
  // 開くのは工程承認の表示で、タスクの作業欄は見えない。選択だけを確かめる。
  await settled(page, '/review');
  assert.equal(await page.locator('#task').inputValue(), working);
  // 計画だけ、ケースだけを指定したリンクには、作業中のタスクを加えない。
  await go(page, '/');
  // 計画を伴わないタスクの指定も、作業中のタスクで置き換えない。
  for (const query of [
    'planId=PLAN-0',
    'caseId=CASE-a&projectId=PROJECT-a',
    'taskId=' + second + '&projectId=PROJECT-a',
  ]) {
    const href = await page.evaluate((query) => {
      const { document, location, PointerEvent } = globalThis;
      const link = document.createElement('a');
      link.href = (query.startsWith('plan') ? '/tasks?' : '/testing?') + query + location.hash;
      document.querySelector('main').append(link);
      link.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      return link.search;
    }, query);
    assert.equal(href, '?' + query);
  }
});

test('要件対応表で計画を切り替えても、持ち運ぶタスクと計画は変わらない', async (t) => {
  const { page, open } = await fixture(t);
  await open(chat, ids);
  await shown(page, chat);
  await go(page, '/traceability');
  const plan = page.locator('#plan');
  await plan.locator('option[value=PLAN-0]').waitFor({ state: 'attached' });
  assert.equal(await plan.inputValue(), '');
  await plan.selectOption('PLAN-0');
  await page.waitForURL((target) => target.searchParams.get('planId') === 'PLAN-0');
  await press(page, '/tasks');
  assert.equal(await shown(page, '/tasks'), working);
  assert.equal(await page.locator('#plan').inputValue(), ids.planId);
});

test('経由中の未保存入力は移動前に確認し、取り消すと入力と指定を残す', async (t) => {
  const { page, open } = await fixture(t);
  await open(chat, ids);
  await shown(page, chat);
  await go(page, '/knowledge');
  const field = page.locator('#create textarea, #create input:not([type=checkbox])').first();
  await field.evaluate((el) => {
    el.value = '未保存';
    el.dispatchEvent(new globalThis.Event('input', { bubbles: true }));
  });
  let accept = false;
  let asked = 0;
  page.on('dialog', (dialog) => {
    asked++;
    return accept ? dialog.accept() : dialog.dismiss();
  });
  await press(page, chat);
  assert.equal(asked, 1);
  assert.equal(new URL(page.url()).pathname, '/knowledge');
  assert.equal(await field.inputValue(), '未保存');
  assert.equal(named(page), 1);
  accept = true;
  await press(page, chat);
  assert.equal(await shown(page, chat), working);
  assert.equal(asked, 2);
});

test('案件の確認を待った移動でも、未保存の入力を確認してから移動する', async (t) => {
  const { page, open } = await fixture(t);
  await open(chat, ids);
  await shown(page, chat);
  await go(page, '/knowledge');
  const field = page.locator('#create textarea, #create input:not([type=checkbox])').first();
  await field.evaluate((el) => {
    el.value = '未保存';
    el.dispatchEvent(new globalThis.Event('input', { bubbles: true }));
  });
  await page.evaluate(() => {
    globalThis.moves = 0;
    globalThis.navigation.addEventListener('navigate', (event) => {
      if (!event.destination.sameDocument) globalThis.moves++;
    });
  });
  for (const accept of [false, true]) {
    let asked = 0;
    const answer = (dialog) => {
      asked++;
      return accept ? dialog.accept() : dialog.dismiss();
    };
    page.on('dialog', answer);
    const projects = await hold(page);
    await refocus(page);
    await projects.reached;
    await press(page, chat);
    // 確認が終わるまでは、尋ねず移動もしない。
    assert.equal(asked, 0);
    if (accept) {
      await projects.release();
      assert.equal(await shown(page, chat), working);
    } else {
      const dialog = page.waitForEvent('dialog');
      await projects.release();
      await dialog;
      await settled(page, '/knowledge');
      assert.equal(await page.evaluate(() => globalThis.moves), 0);
      assert.equal(await field.inputValue(), '未保存');
      assert.equal(named(page), 1);
    }
    assert.equal(asked, 1);
    page.off('dialog', answer);
  }
});

test('経由中の案件の確認が遅れても失敗しても、作業中のタスクを開く', async (t) => {
  const { page, open } = await fixture(t);
  await open(chat, ids);
  await shown(page, chat);
  await go(page, '/settings');
  await page.evaluate(() => {
    globalThis.moves = 0;
    globalThis.navigation.addEventListener('navigate', (event) => {
      if (!event.destination.sameDocument) globalThis.moves++;
    });
  });
  const projects = await hold(page);
  await refocus(page);
  await projects.reached;
  await press(page, chat);
  // 案件が変わっている場合に備え、確認が終わるまで移動を始めない。
  assert.equal(await page.evaluate(() => globalThis.moves), 0);
  await projects.release();
  assert.equal(await shown(page, chat), working);

  // 確認中に選ばない画面へ移る場合は待たず、次に選ぶ画面で照合する。
  await go(page, '/settings');
  const fail = (route) => route.fulfill({ status: 500, json: { error: '失敗' } });
  await page.route('**/api/projects', fail);
  await refocus(page);
  await page.locator('#app-nav[data-project-state=error]').waitFor();
  await press(page, '/knowledge');
  await page.waitForURL((target) => target.pathname === '/knowledge');
  await page.locator('#app-nav[data-project-state=error]').waitFor();
  assert.equal(named(page), 1);
  await page.unroute('**/api/projects', fail);
  await press(page, '/review');
  assert.equal(await shown(page, '/review'), working);
});

test('タスクを選んでいなければ、経由しても従来の初期選択で開く', async (t) => {
  const { page, open } = await fixture(t);
  for (const [path, initial] of Object.entries({
    '/tasks': first,
    [chat]: first,
    '/review': first,
    '/testing': '',
    '/inspection': '',
    '/ai-rules.html': first,
  })) {
    await open('/settings');
    await settled(page, '/settings');
    await go(page, '/design');
    await press(page, path);
    assert.equal(await shown(page, path), initial, path);
    assert.ok(await notice(page).isHidden());
  }
  // 観点表で「表のみ管理」を選んだ状態も、選択なしとして扱う。
  await open('/inspection', ids);
  await shown(page, '/inspection');
  await page.locator('#task').selectOption('');
  await go(page, '/settings');
  assert.equal(named(page), 0);
});
