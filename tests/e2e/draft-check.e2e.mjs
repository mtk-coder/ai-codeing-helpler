import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { setup } from '../helpers/review.mjs';
import { reply } from '../helpers/ai-provider.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { server } from '../../app/server/web.mjs';
import { context } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { change } from '../../app/services/projects/registry.mjs';

async function fixture(t) {
  const { repo } = setup(t);
  const c = context(repo);
  updateProjects(c, (db) =>
    change(db, { action: 'create', directory: repo, name: '合成', defaults: { other: 1 } }),
  );
  const original = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-draft-key';
  t.after(() => {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  });
  let url;
  t.mock.method(console, 'log', (s) => {
    url = new URL(s.slice('Dashboard: '.length));
  });
  const calls = [];
  const finding = {
    location: '2行目',
    reason: '空白も保存される',
    example: '<img> 空白を拒否する',
  };
  let answer = { findings: ['missing', 'improvement'].map((kind) => ({ ...finding, kind })) };
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls.push(JSON.parse(options.body));
    const input = JSON.parse(calls.at(-1).messages[0].content);
    if (['SPEC', 'DESIGN'].includes(input.kind))
      return reply({
        findings: answer.findings.map((entry, index) => ({
          ...entry,
          before: '項目' + (index + 1),
          after: '項目' + (index + 1) + 'の追記',
        })),
      });
    return reply(answer);
  });
  const srv = server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  const go = async (path) => page.goto(url.origin + path + url.hash);
  return {
    c,
    page,
    go,
    calls,
    finding,
    setAnswer(value) {
      answer = value;
    },
  };
}

test('初期設定と個別画面の全下書きで確認後だけ送信し、失敗後も保存できる', async (t) => {
  const { c, page, go, calls, finding, setAnswer } = await fixture(t);
  await go('/projects');
  const setupRoot = page.locator('#setup');
  const toggle = setupRoot.getByLabel(/下書きのAIチェックを使う/);
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await page.locator('.draft-check:visible').count(), 0);
  await toggle.check();
  await setupRoot.getByText('初期設定を保存', { exact: true }).click();
  await setupRoot.getByText('初期設定を保存しました。', { exact: true }).waitFor();
  await page.reload();
  assert.equal(await toggle.isChecked(), true);
  const before = readProjects(c);
  assert.deepEqual(before.projects[0].defaults, { other: 1, draftCheck: true });
  async function check(form, kind) {
    const box = form.locator('.draft-check');
    const preview = box.getByText('送信内容を確認');
    await box.locator('select').selectOption('Claude');
    const count = calls.length;
    await preview.click();
    await box.locator('pre').waitFor();
    const payload = JSON.parse(await box.locator('pre').textContent());
    const draft = JSON.parse(payload.messages[0].content);
    assert.equal(draft.kind, kind);
    if (kind === 'CHECKLIST') assert.deepEqual(draft.items, ['項目1', '項目2']);
    else assert.equal(draft.content, '項目1\n項目2');
    assert.equal(calls.length, count);
    await box.getByText('承認して送信').click();
    await box.getByText('不足機能の可能性').waitFor();
    await box.getByText('任意の改善案').waitFor();
    assert.equal(await box.locator('img').count(), 0);
    assert.equal(calls.length, count + 1);
    assert.deepEqual(calls.at(-1), payload);
    assert.deepEqual(readProjects(c), before);
    const apply = box.getByText('選択した提案を反映');
    if (!['SPEC', 'DESIGN'].includes(kind)) {
      assert.equal(await apply.count(), 0);
      return;
    }
    const boxes = box.getByRole('checkbox');
    assert.equal(await boxes.count(), 2);
    assert.ok(await apply.isDisabled());
    assert.deepEqual(await box.locator('pre').allTextContents(), [
      '項目1',
      '項目1の追記',
      '項目2',
      '項目2の追記',
    ]);
    const drafts = box.locator('textarea');
    await drafts.first().fill('一つ目の修正版');
    await boxes.first().check();
    await boxes.last().check();
    await drafts.last().fill('   ');
    await apply.click();
    await box.getByText(/提案2の反映本文案を入力/).waitFor();
    assert.equal(await form.locator('textarea').first().inputValue(), '項目1\n項目2');
    await drafts.last().fill('二つ目の修正版');
    await boxes.first().uncheck();
    await boxes.first().check();
    if (kind === 'SPEC') await boxes.last().uncheck();
    assert.equal(await drafts.first().inputValue(), '一つ目の修正版');
    assert.deepEqual(await box.locator('pre').allTextContents(), [
      '項目1',
      '一つ目の修正版',
      '項目2',
      '二つ目の修正版',
    ]);
    assert.deepEqual(readProjects(c), before);
    assert.equal(calls.length, count + 1);
    await apply.click();
    await box.getByText(/下書きに反映しました/).waitFor();
    const body = form.locator('textarea').first();
    assert.equal(
      await body.inputValue(),
      '一つ目の修正版\n' + (kind === 'DESIGN' ? '二つ目の修正版' : '項目2'),
    );
    assert.equal(await apply.count(), 0);
    assert.equal(calls.length, count + 1);
    assert.deepEqual(readProjects(c), before);
    const undo = form.getByText('直前のAI反映を元に戻す');
    await body.fill('前に追記' + (await body.inputValue()));
    await body.fill((await body.inputValue()) + '末尾に追記');
    await undo.click();
    await form.getByText(/下書きで元に戻しました/).waitFor();
    assert.equal(await body.inputValue(), '前に追記項目1\n項目2末尾に追記');
    assert.equal(await undo.isVisible(), false);
    assert.deepEqual(readProjects(c), before);
    assert.equal(calls.length, count + 1);
    await body.fill('項目1\n項目2');
  }
  for (const [key, kind] of Object.entries({
    spec: 'SPEC',
    design: 'DESIGN',
    inspection: 'CHECKLIST',
    rule: 'RULE',
  })) {
    const area = setupRoot.locator('[data-kind=' + key + ']');
    await area.locator(':scope > summary').click();
    await area.getByLabel('タイトル（必須）').fill('合成');
    await area.locator('textarea').fill('項目1\n項目2');
    await check(area, kind);
  }
  await go('/design');
  const editor = page.locator('#editor');
  await page.locator('#title').fill('合成');
  await page.locator('#content').fill('項目1\n項目2');
  await check(editor, 'SPEC');
  await page.locator('#type').selectOption('DESIGN');
  await check(editor, 'DESIGN');
  await go('/inspection');
  await page.locator('#title').fill('合成');
  await page.locator('#items textarea').first().fill('項目1');
  await page.locator('#add').click();
  await page.locator('#items textarea').last().fill('項目2');
  await check(editor, 'CHECKLIST');
  await go('/ai-rules.html');
  await page.locator('#title').fill('合成');
  await page.locator('#text').fill('項目1\n項目2');
  await check(editor, 'RULE');
  const box = editor.locator('.draft-check');
  const preview = box.getByText('送信内容を確認');
  await preview.click();
  await box.locator('pre').waitFor();
  await page.locator('#text').fill('修正');
  assert.equal(await box.locator('pre').count(), 0);
  assert.equal(calls.length, 8);
  for (const [value, label] of [
    [{ findings: [] }, /指摘なし/],
    [{}, /チェックできませんでした/],
  ]) {
    setAnswer(value);
    await preview.click();
    await box.getByText('承認して送信').click();
    await box.getByText(label).waitFor();
  }
  await page.locator('#save').click();
  await page.locator('#item option').nth(1).waitFor({ state: 'attached' });
  assert.equal(readProjects(c).projects[0].aiRules.rules[0].text, '修正');
  setAnswer({ findings: [{ ...finding, kind: 'missing' }] });
  await go('/design');
  const content = page.locator('#content');
  await page.locator('#title').fill('合成');
  await content.fill('項目1と項目1');
  await box.locator('select').selectOption('Claude');
  const choose = async () => {
    await preview.click();
    await box.getByText('承認して送信').click();
    await box.getByRole('checkbox').check();
  };
  const apply = box.getByText('選択した提案を反映');
  // AI 応答がローカルに届いた後でも、画面が更新されたら以前の結果は捨てる。
  const arrived = Promise.withResolvers();
  const release = Promise.withResolvers();
  const delay = async (route) => {
    if (route.request().method() !== 'POST' || route.request().postDataJSON().action !== 'send')
      return route.continue();
    const response = await route.fetch();
    arrived.resolve();
    await release.promise;
    await route.fulfill({ response });
  };
  await page.route('**/api/draft-check', delay);
  await preview.click();
  await box.getByText('承認して送信').click();
  await arrived.promise;
  await content.fill('途中編集');
  await content.fill('項目1と項目1');
  const received = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/draft-check') && response.request().method() === 'POST',
  );
  release.resolve();
  await received;
  await page.unroute('**/api/draft-check', delay);
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)),
      ),
  );
  assert.equal(await apply.count(), 0);
  await choose();
  await apply.click();
  await box.getByText(/一意に特定/).waitFor();
  assert.equal(await content.inputValue(), '項目1と項目1');
  await content.fill('項目1');
  assert.equal(await apply.count(), 0);
  await choose();
  await page.locator('#add').click();
  assert.equal(await apply.count(), 0);
  await page.locator('#title').fill('合成');
  await content.fill('項目1');
  await choose();
  for (const value of [false, true])
    updateProjects(c, (db) => {
      db.projects[0].defaults.draftCheck = value;
    });
  if (await apply.count()) await apply.click();
  await apply.waitFor({ state: 'detached' });
  assert.equal(await content.inputValue(), '項目1');
  await choose();
  await box.locator('textarea').fill('修正した項目1');
  await apply.click();
  await box.getByText(/下書きに反映しました/).waitFor();
  assert.equal(await content.inputValue(), '修正した項目1');
  assert.equal(readProjects(c).projects[0].tasks?.length ?? 0, 0);
  await content.fill('修正した項目1と手修正');
  await page.locator('#save').click();
  await page
    .locator('#status')
    .getByText(/タスク一覧/)
    .first()
    .waitFor();
  const stored = readProjects(c);
  await choose();
  assert.deepEqual(readProjects(c), stored);
  await page
    .locator('#status')
    .getByText(/タスク一覧/)
    .first()
    .waitFor();
  await apply.click();
  await box.getByText(/下書きに反映しました/).waitFor();
  await content.fill((await content.inputValue()) + 'を再保存');
  await page.locator('#save').click();
  await page
    .getByText(/保存しました。/)
    .first()
    .waitFor();
  await page.reload();
  await content.waitFor();
  assert.equal(await content.inputValue(), '修正した項目1の追記と手修正を再保存');
  const undo = page.getByText('直前のAI反映を元に戻す');
  const snapshot = readProjects(c);
  const count = calls.length;
  await undo.waitFor();
  await content.fill('修正した項目1の別案と手修正を再保存');
  await undo.click();
  await page.getByText(/一括取消は行いません/).waitFor();
  assert.match(
    await page.locator('.draft-undo pre').textContent(),
    /反映前.*反映後.*現在の下書き/s,
  );
  assert.equal(await content.inputValue(), '修正した項目1の別案と手修正を再保存');
  await page.reload();
  await undo.waitFor();
  await content.fill('先頭' + (await content.inputValue()));
  await undo.click();
  await page.getByText(/下書きで元に戻しました/).waitFor();
  assert.equal(await content.inputValue(), '先頭修正した項目1と手修正を再保存');
  assert.deepEqual(readProjects(c), snapshot);
  assert.equal(calls.length, count);
  await page.reload();
  await undo.waitFor();
  for (const id of [null, snapshot.activeProjectId])
    updateProjects(c, (db) => {
      db.activeProjectId = id;
    });
  await undo.click();
  await page.getByText(/一括取消は行いません/).waitFor();
  assert.equal(await content.inputValue(), '修正した項目1の追記と手修正を再保存');
  await page.reload();
  await undo.waitFor();
  updateProjects(c, (db) => {
    db.projects[0].documents[0].title = '別画面の変更';
  });
  await undo.click();
  await page.getByText(/一括取消は行いません/).waitFor();
  assert.equal(await content.inputValue(), '修正した項目1の追記と手修正を再保存');
  await page.locator('#add').click();
  assert.equal(await undo.isVisible(), false);
  await go('/projects');
  const area = setupRoot.locator('[data-kind=design]');
  // 前に開いた状態は、同じタブで再び表示しても保たれる。
  await area.and(page.locator('[open]')).waitFor();
  await area.getByLabel('タイトル（必須）').fill('初期設計');
  await area.locator('textarea').fill('手編集した項目1');
  const design = area.locator('.draft-check');
  await design.locator('select').selectOption('Claude');
  await design.getByText('送信内容を確認').click();
  await design.getByText('承認して送信').click();
  await design.getByRole('checkbox').check();
  await design.getByText('選択した提案を反映').click();
  await design.getByText(/下書きに反映しました/).waitFor();
  await area.getByText('設計書を作成', { exact: true }).click();
  await area.getByText('設計書を作成しました。').waitFor();
  const created = readProjects(c);
  await go('/design');
  await page.locator('#list button').filter({ hasText: '初期設計' }).click();
  await undo.click();
  await page.getByText(/下書きで元に戻しました/).waitFor();
  assert.equal(await content.inputValue(), '手編集した項目1');
  assert.deepEqual(readProjects(c), created);
  await page.locator('#save').click();
  await page.locator('#status').filter({ hasText: '保存しました。' }).waitFor();
  await page.reload();
  await page.locator('#list button').filter({ hasText: '初期設計' }).click();
  assert.equal(await content.inputValue(), '手編集した項目1');
  assert.equal(await undo.isVisible(), false);
  assert.equal(
    readProjects(c).projects[0].draftUndos[created.projects[0].documents[1].id],
    undefined,
  );
});

test('取消記録の取得保留・失敗中に改題し、遅い旧応答を捨て再読込後も元に戻す', async (t) => {
  const { c, page, go, calls } = await fixture(t);
  await go('/design');
  const projectId = readProjects(c).activeProjectId;
  const doc = await page.evaluate(async (projectId) => {
    const { api } = await import('/static/api/client.js');
    return api('/api/design', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        action: 'create',
        type: 'DESIGN',
        title: '試験',
        content: '新本文',
        draftUndo: [{ start: 0, before: '旧本文', after: '新本文' }],
      }),
    });
  }, projectId);
  const undo = page.locator('.draft-undo button').filter({ hasText: '直前のAI反映' });
  const path = '**/api/design?*undo=1';
  const release = Promise.withResolvers();
  const started = Promise.withResolvers();
  const finished = Promise.withResolvers();
  await page.route(
    path,
    async (route) => {
      const response = await route.fetch();
      started.resolve();
      await release.promise;
      await route.fulfill({ response });
      finished.resolve();
    },
    { times: 1 },
  );
  await page.reload();
  await started.promise;
  const rename = async (title) => {
    await page.fill('#title', title);
    await page.click('#save');
    await page.locator('#status').filter({ hasText: '保存しました' }).waitFor();
    await undo.waitFor();
    const project = readProjects(c).projects[0];
    assert.equal(project.documents[0].title, title);
    assert.equal(project.draftUndos[doc.id].changes[0].before, '旧本文');
  };
  await rename('保留中の改題');
  await page.fill('#content', '新本文を追記');
  release.resolve();
  await finished.promise;
  await undo.click();
  await page.getByText(/下書きで元に戻しました/).waitFor();
  assert.equal(await page.inputValue('#content'), '旧本文を追記');
  await page.route(path, (route) => route.abort(), { times: 1 });
  await page.reload();
  await page.getByText('反映記録を再取得').waitFor();
  await page.fill('#content', '取得失敗時の手修正');
  await page.click('#save');
  await page.locator('#error').filter({ hasText: '反映記録を確認できません' }).waitFor();
  assert.equal(await page.inputValue('#content'), '取得失敗時の手修正');
  assert.equal(readProjects(c).projects[0].documents[0].content, '新本文');
  await page.fill('#content', '新本文');
  await rename('失敗時の改題');
  await page.reload();
  await undo.click();
  await page.getByText(/下書きで元に戻しました/).waitFor();
  assert.equal(await page.inputValue('#content'), '旧本文');
  assert.equal(await page.inputValue('#title'), '失敗時の改題');
  assert.equal(calls.length, 0);
});

test('反映直前の確認に再確認が重なっても反映し、設定が変わったときは理由と文案を残す', async (t) => {
  const { c, page, go, calls } = await fixture(t);
  updateProjects(c, (db) => {
    db.projects[0].defaults.draftCheck = true;
  });
  await go('/design');
  await page.selectOption('#type', 'DESIGN');
  await page.fill('#title', '重複');
  const body = page.locator('#content');
  const box = page.locator('.draft-check');
  const notice = page.locator('.draft-notice');
  const choose = async (text) => {
    await body.fill('項目1/乙節');
    await box.getByText('送信内容を確認').click();
    await box.getByText('承認して送信').click();
    await box.getByRole('checkbox').first().check();
    await box.locator('textarea').first().fill(text);
  };
  await box.locator('select').selectOption('Claude');
  // 反映直前の確認を止め、3秒ごとの再確認か案件の再確認が始まってから応答を返す。
  const overlap = async (trigger) => {
    const held = [];
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const release = Promise.withResolvers();
    const hold = async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      held.push(route);
      (held.length === 1 ? first : second).resolve();
      await release.promise;
      await route.fulfill({ response });
    };
    await page.route('**/api/draft-check', hold);
    await box.getByText('選択した提案を反映').click();
    await first.promise;
    await trigger?.();
    await second.promise;
    release.resolve();
    await box.getByText(/下書きに反映しました/).waitFor();
    await page.unroute('**/api/draft-check', hold);
  };
  await choose('定期の再確認と重なる文案');
  await overlap();
  assert.equal(await body.inputValue(), '定期の再確認と重なる文案/乙節');
  await choose('案件の再確認と重なる文案');
  await overlap(() => page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus'))));
  assert.equal(await body.inputValue(), '案件の再確認と重なる文案/乙節');
  await choose('残したい文案');
  updateProjects(c, (db) => {
    db.projects[0].defaults.draftCheck = false;
    db.projects[0].draftCheckRevision = (db.projects[0].draftCheckRevision ?? 0) + 1;
  });
  const apply = box.getByText('選択した提案を反映');
  if (await apply.count()) await apply.click({ timeout: 1000 }).catch(() => {});
  await notice.getByText(/反映していません/).waitFor();
  assert.equal(await notice.locator('pre').textContent(), '残したい文案');
  assert.equal(await body.inputValue(), '項目1/乙節');
  assert.equal(await box.isVisible(), false);
  await notice.getByText('控えを閉じる').click();
  assert.equal(await notice.isVisible(), false);
  assert.equal(calls.length, 3);
});

// 送信か確認の応答を、release() まで画面へ渡さない。
async function holdCheck(page, glob, match) {
  const arrived = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  const handler = async (route) => {
    if (!match(route.request())) return route.fallback();
    const response = await route.fetch();
    arrived.resolve();
    await gate.promise;
    // 画面が読み込み直された後は、応答を渡す先がない。
    await route.fulfill({ response }).catch(() => {});
    delivered.resolve();
  };
  await page.route(glob, handler);
  return {
    arrived: arrived.promise,
    async release() {
      gate.resolve();
      await delivered.promise;
      await page.unroute(glob, handler);
    },
  };
}
const sends = (request) => request.method() === 'POST' && request.postDataJSON().action === 'send';
const gets = (request) => request.method() === 'GET';
const returnToWindow = (page) =>
  page.evaluate(() => {
    for (const name of ['blur', 'focus']) globalThis.dispatchEvent(new globalThis.Event(name));
  });

for (const [path, kind] of [
  ['/design', '設計書'],
  ['/ai-rules.html', '規約'],
  ['/inspection', '観点表'],
])
  test(
    'AIチェック中に別の画面から戻っても結果を示し、設定が変われば理由を示す：' + kind,
    async (t) => {
      const { c, page, go, calls } = await fixture(t);
      const toggle = (value) =>
        updateProjects(c, (db) => {
          db.projects[0].defaults.draftCheck = value;
        });
      toggle(true);
      await go(path);
      await page.locator('#title').fill('合成');
      const body = page.locator(
        { '/design': '#content', '/ai-rules.html': '#text', '/inspection': '#items textarea' }[
          path
        ],
      );
      await body.first().fill('項目1/項目2');
      const box = page.locator('.draft-check');
      await box.locator('select').selectOption('Claude');
      const start = async () => {
        await box.getByText('送信内容を確認').click();
        await box.getByText('承認して送信').waitFor();
        const held = await holdCheck(page, '**/api/draft-check', sends);
        await box.getByText('承認して送信').click();
        await held.arrived;
        return held;
      };
      const first = await start();
      // 案件の再確認が終わる前に、送信の応答が届く順番にする。
      const project = await holdCheck(page, '**/api/projects', gets);
      await returnToWindow(page);
      await project.arrived;
      await first.release();
      await project.release();
      await box.getByText('不足機能の可能性').waitFor();
      assert.equal(calls.length, 1);
      const second = await start();
      toggle(false);
      toggle(true);
      await second.release();
      const notice = page.locator('.draft-notice');
      await notice
        .getByText(/変わったため、AIチェックの結果を表示していません.*送信は済んでいます/)
        .waitFor();
      assert.equal(await box.getByText('不足機能の可能性').count(), 0);
      assert.equal(await body.first().inputValue(), '項目1/項目2');
      assert.equal(calls.length, 2);
    },
  );

for (const [path, kind, actions] of [
  [
    '/design',
    '設計書',
    {
      保存: (page) => page.click('#save'),
      別の資料: (page) => page.locator('#list button').filter({ hasText: '別の資料' }).click(),
    },
  ],
  [
    '/ai-rules.html',
    '規約',
    {
      保存: (page) => page.click('#save'),
      種類の変更: (page) => page.selectOption('#kind', 'TEMPLATE'),
    },
  ],
  [
    '/inspection',
    '観点表',
    {
      項目の追加: (page) => page.click('#add'),
      用途の変更: (page) => page.selectOption('#purpose', 'security'),
      新しい表: (page) => page.click('#new'),
    },
  ],
])
  for (const [name, act] of Object.entries(actions))
    test(
      'AIチェック中の操作で結果を出せないときは送信済みと示す：' + kind + '・' + name,
      async (t) => {
        const { c, page, go, calls } = await fixture(t);
        updateProjects(c, (db) => {
          db.projects[0].defaults.draftCheck = true;
          const task = { id: 'TASK-A', title: '合成タスク', planId: 'P', stepId: 'S' };
          db.projects[0].plans = [{ id: 'P', title: '計画', steps: [{ id: 'S', title: '工程' }] }];
          db.projects[0].tasks = [task];
          db.projects[0].records.push({ ...task });
        });
        // 未保存の入力を破棄するかの確認には「はい」と答える。
        page.on('dialog', (dialog) => dialog.accept());
        await go(path);
        if (path === '/inspection') await page.selectOption('#task', 'TASK-A');
        if (path === '/design') {
          await page.fill('#title', '別の資料');
          await page.fill('#content', '別の本文');
          await page.click('#save');
          await page.locator('#status').filter({ hasText: '保存しました' }).waitFor();
          await page.click('#add');
        }
        await page.fill('#title', '合成');
        const body =
          { '/design': '#content', '/ai-rules.html': '#text' }[path] ?? '#items textarea';
        await page.locator(body).first().fill('項目1/項目2');
        const box = page.locator('.draft-check');
        const notice = page.locator('.draft-notice');
        await box.locator('select').selectOption('Claude');
        await box.getByText('送信内容を確認').click();
        await box.getByText('承認して送信').waitFor();
        const held = await holdCheck(page, '**/api/draft-check', sends);
        await box.getByText('承認して送信').click();
        await held.arrived;
        await act(page);
        const message = notice.getByText(/結果を表示していません.*済んでいる可能性/);
        await message.waitFor();
        await held.release();
        // 応答が届いた後の処理を終えても、案内だけが残る。
        await page.evaluate(
          () =>
            new Promise((resolve) => globalThis.requestAnimationFrame(() => setTimeout(resolve))),
        );
        await message.waitFor();
        assert.doesNotMatch(await notice.textContent(), /項目1/);
        assert.equal(await page.getByText('不足機能の可能性').count(), 0);
        assert.equal(calls.length, 1);
        await notice.getByText('案内を閉じる').click();
        assert.equal(await notice.isVisible(), false);
      },
    );

test('AIチェック中に案件が切り替わると、読み込み直した画面で送信済みと示す', async (t) => {
  const { c, page, go, calls } = await fixture(t);
  updateProjects(c, (db) => {
    db.projects[0].defaults.draftCheck = true;
    db.projects.push({ ...db.projects[0], id: 'PROJECT-B', name: '合成2', documents: [] });
  });
  await go('/design');
  await page.fill('#title', '合成');
  await page.fill('#content', '項目1/項目2');
  const box = page.locator('.draft-check');
  await box.locator('select').selectOption('Claude');
  await box.getByText('送信内容を確認').click();
  await box.getByText('承認して送信').waitFor();
  const held = await holdCheck(page, '**/api/draft-check', sends);
  await box.getByText('承認して送信').click();
  await held.arrived;
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-B';
  });
  await Promise.all([page.waitForEvent('load'), returnToWindow(page)]);
  await held.release();
  const notice = page.locator('.draft-notice');
  await notice.getByText(/前に送信したAIチェックの結果を表示していません/).waitFor();
  assert.doesNotMatch(await notice.textContent(), /項目/);
  await notice.getByText('案内を閉じる').click();
  await page.reload();
  await box.waitFor();
  assert.equal(await notice.isVisible(), false);
  assert.equal(calls.length, 1);
});

for (const width of [1280, 360])
  test('反映しなかった理由を画面内に示し、別の資料には出さない：幅' + width, async (t) => {
    const { c, page, go } = await fixture(t);
    await page.setViewportSize({ width, height: 800 });
    updateProjects(c, (db) => {
      db.projects[0].defaults.draftCheck = true;
    });
    await go('/design');
    const box = page.locator('.draft-check');
    const notice = page.locator('.draft-notice');
    const apply = box.getByText('選択した提案を反映');
    const choose = async () => {
      await page.fill('#title', '合成');
      await page.fill('#content', '項目1/項目2');
      await box.locator('select').selectOption('Claude');
      await box.getByText('送信内容を確認').click();
      await box.getByText('承認して送信').click();
      await box.getByRole('checkbox').first().check();
      await box.locator('textarea').first().fill('長い文案'.repeat(300));
    };
    await choose();
    // 定期の再確認が先に気づかないよう、反映を押すまで確認の要求をサーバーへ渡さない。
    const pressed = Promise.withResolvers();
    const wait = async (route) => {
      if (gets(route.request())) await pressed.promise;
      await route.continue();
    };
    await page.route('**/api/draft-check', wait);
    for (const value of [false, true])
      updateProjects(c, (db) => {
        db.projects[0].defaults.draftCheck = value;
      });
    await apply.press('Enter');
    pressed.resolve();
    const reason = notice.locator('p').first();
    await reason.and(page.locator(':focus')).waitFor();
    await page.unroute('**/api/draft-check', wait);
    const shown = await reason.evaluate((node) => {
      const { top, bottom, left, right } = node.getBoundingClientRect();
      const front = globalThis.document.elementFromPoint((left + right) / 2, top + 4);
      return {
        inside: top >= 0 && bottom <= globalThis.innerHeight,
        clear: node.contains(front),
        fits: globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      };
    });
    assert.deepEqual(shown, { inside: true, clear: true, fits: true });
    const focused = (locator) =>
      locator.evaluate((node) => node === globalThis.document.activeElement);
    await notice.getByText('控えを閉じる').press('Enter');
    assert.equal(await notice.isVisible(), false);
    assert.equal(await focused(page.locator('#content')), true);
    await choose();
    const held = await holdCheck(page, '**/api/draft-check', gets);
    await apply.click();
    await held.arrived;
    await page.locator('#add').click();
    const answered = page.waitForResponse('**/api/draft-check');
    await held.release();
    await answered;
    await page.evaluate(
      () => new Promise((resolve) => globalThis.requestAnimationFrame(() => setTimeout(resolve))),
    );
    assert.equal(await notice.isVisible(), false);
    assert.equal(await page.inputValue('#content'), '');
  });

test('元に戻す確認に案件の再確認が重なっても、下書きを元に戻す', async (t) => {
  const { c, page, go } = await fixture(t);
  updateProjects(c, (db) => {
    db.projects[0].defaults.draftCheck = true;
  });
  await go('/design');
  await page.fill('#title', '合成');
  await page.fill('#content', '項目1/項目2');
  const box = page.locator('.draft-check');
  await box.locator('select').selectOption('Claude');
  await box.getByText('送信内容を確認').click();
  await box.getByText('承認して送信').click();
  await box.getByRole('checkbox').first().check();
  await box.getByText('選択した提案を反映').click();
  await box.getByText(/下書きに反映しました/).waitFor();
  const version = await holdCheck(page, '**/api/draft-check', gets);
  await page.getByText('直前のAI反映を元に戻す').click();
  await version.arrived;
  const project = await holdCheck(page, '**/api/projects', gets);
  await returnToWindow(page);
  await project.arrived;
  await version.release();
  await project.release();
  await page.getByText(/下書きで元に戻しました/).waitFor();
  assert.equal(await page.inputValue('#content'), '項目1/項目2');
});

test('長文の提案を保存・再読込して取消でき、記録込み上限超過時は下書きと取消を保つ', async (t) => {
  const { c, page, go, calls } = await fixture(t);
  page.setDefaultTimeout(60000);
  updateProjects(c, (db) => {
    db.projects[0].defaults.draftCheck = true;
  });
  await go('/design');
  await page.selectOption('#type', 'DESIGN');
  await page.fill('#title', '容量');
  await page.fill('#content', '項目1/乙節/丙節');
  const box = page.locator('.draft-check');
  await box.locator('select').selectOption('Claude');
  await box.getByText('送信内容を確認').click();
  await box.getByText('承認して送信').click();
  await box.getByRole('checkbox').first().check();
  const fill = (el, length) =>
    el.evaluate((node, n) => {
      node.value = 'あ'.repeat(n);
      node.dispatchEvent(new globalThis.Event('input', { bubbles: true }));
    }, length);
  await fill(box.locator('textarea').first(), 2800000);
  await box.getByText('選択した提案を反映').click();
  const undo = page.getByText('直前のAI反映を元に戻す');
  await undo.waitFor();
  await page.click('#save');
  await page.locator('#status').filter({ hasText: '保存しました' }).waitFor();
  const project = readProjects(c).projects[0];
  const doc = project.documents[0];
  assert.ok(doc.content === 'あ'.repeat(2800000) + '/乙節/丙節');
  assert.equal(project.draftUndos[doc.id].changes[0].after.length, 2800000);
  await page.reload();
  await undo.waitFor();
  const body = page.locator('#content');
  await body.evaluate((node) => {
    node.value += 'あ'.repeat(2792350);
    node.dispatchEvent(new globalThis.Event('input', { bubbles: true }));
  });
  await page.click('#save');
  await page.getByText(/取消記録を含む保存上限/).waitFor();
  assert.ok(readProjects(c).projects[0].documents[0].content === doc.content);
  await undo.click();
  await page.getByText(/下書きで元に戻しました/).waitFor();
  assert.ok(await body.evaluate((node) => node.value === '項目1/乙節/丙節' + 'あ'.repeat(2792350)));
  assert.equal(calls.length, 1);
});

test('保存済み反映の上で新案だけを取り消し、取得失敗後も選択と編集を保って再取得する', async (t) => {
  const { c, page, go, calls } = await fixture(t);
  updateProjects(c, (db) => {
    db.projects[0].defaults.draftCheck = true;
  });
  await go('/design');
  const projectId = readProjects(c).activeProjectId;
  const { id } = await page.evaluate(async (projectId) => {
    const { api } = await import('/static/api/client.js');
    return api('/api/design', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        action: 'create',
        type: 'DESIGN',
        title: '既存',
        content: '甲節/項目2/丙節',
        draftUndo: [{ start: 0, before: '原文', after: '甲節' }],
      }),
    });
  }, projectId);
  const body = page.locator('#content');
  const box = page.locator('.draft-check');
  const undo = page.getByText('直前のAI反映を元に戻す');
  const apply = box.getByText('選択した提案を反映');
  const retry = page.getByText('反映記録を再取得');
  const proposal = box.locator('textarea').nth(1);
  const selected = box.getByRole('checkbox').nth(1);
  const choose = async () => {
    await box.locator('select').selectOption('Claude');
    await box.getByText('送信内容を確認').click();
    await box.getByText('承認して送信').click();
    await selected.check();
    await proposal.fill('新案');
    await apply.click();
  };
  const save = async (status = 200) => {
    const response = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().includes('/api/design?'),
    );
    await page.click('#save');
    assert.equal((await response).status(), status);
    if (status === 200) await page.locator('#status').filter({ hasText: '保存しました' }).waitFor();
  };
  const project = () => readProjects(c).projects[0];
  const tasks = project().tasks;
  await page.reload();
  await undo.waitFor();
  await choose();
  await box.getByText(/下書きに反映しました/).waitFor();
  await body.fill('手入力' + (await body.inputValue()));
  await body.fill((await body.inputValue()) + '末尾');
  await undo.click();
  await page.getByText(/下書きで元に戻しました/).waitFor();
  assert.equal(await body.inputValue(), '手入力甲節/項目2/丙節末尾');
  await save();
  assert.deepEqual(project().draftUndos[id].changes, [{ start: 3, before: '原文', after: '甲節' }]);
  await page.reload();
  await undo.click();
  await page.getByText(/下書きで元に戻しました/).waitFor();
  assert.equal(await body.inputValue(), '手入力原文/項目2/丙節末尾');
  await page.route('**/api/design?*undo=1', (r) => r.abort(), { times: 1 });
  await page.reload();
  await retry.waitFor();
  await body.fill('追記' + (await body.inputValue()));
  await choose();
  await box.getByText(/反映記録の取得完了/).waitFor();
  assert.equal(await body.inputValue(), '追記手入力甲節/項目2/丙節末尾');
  await retry.click();
  await undo.waitFor();
  assert.ok(await selected.isChecked());
  assert.equal(await proposal.inputValue(), '新案');
  await apply.click();
  await box.getByText(/下書きに反映しました/).waitFor();
  await save();
  await page.reload();
  await undo.waitFor();
  assert.equal(await body.inputValue(), '追記手入力甲節/新案/丙節末尾');
  await undo.click();
  await page.getByText(/下書きで元に戻しました/).waitFor();
  assert.equal(await body.inputValue(), '追記手入力甲節/項目2/丙節末尾');
  await page.evaluate(
    async ({ id, projectId }) => {
      const { api } = await import('/static/api/client.js');
      await api('/api/design', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, id, action: 'update', title: '別画面の変更' }),
      });
    },
    { id, projectId },
  );
  const latest = project();
  await save(409);
  assert.deepEqual(project(), latest);
  assert.equal(await body.inputValue(), '追記手入力甲節/項目2/丙節末尾');
  assert.deepEqual(project().tasks, tasks);
  assert.equal(calls.length, 2);
});
