import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { setup, git } from '../helpers/review.mjs';
import { reply } from '../helpers/ai-provider.mjs';
import { answer, clear, attachSpec } from '../helpers/chat-candidates.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { context } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { server } from '../../app/server/web.mjs';

test('実装チャットは確認した範囲だけ送信し、同じ結果の部分承認・追加指示と案件切替を分離する', (t) => implementationChat(t, false));
test('工程確認だけをオフにしたまま実装依頼から全ブロックの承認まで進める', (t) => implementationChat(t, true));

async function implementationChat(t, gateOff) {
  const original = 'def price(x, y):\n    return (x +' + '\n'.repeat(12) + '        y)\n';
  const { repo, file } = setup(t, 'note.txt', original);
  const second = setup(t);
  const c = context(repo);
  const state = () => [
    git(repo, 'rev-parse', 'HEAD'),
    git(repo, 'show', ':note.txt'),
    readFileSync(file, 'utf8'),
  ];
  const before = state();
  writeFileSync(file, original.replace('x +', 'x *').replace('        y)', '        2)'));
  const patch = git(repo, 'diff', '--', 'note.txt');
  writeFileSync(file, original);
  const calls = [];
  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-only';
  t.after(() => {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    calls.push(JSON.parse(options.body));
    if (calls.length === 1) return reply(clear);
    return calls.length === 2
      ? reply(answer(patch, ['冒頭 <img src=x>', '末尾']))
      : new Response('', { status: 400 });
  });
  let url;
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) url = new URL(line.slice(11));
  });
  const srv = server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const tasks = ['a', 'b'].map((id) => ({
    id: 'TASK-' + id,
    title: '編集' + id,
    specIds: [],
    stepId: null,
    dependsOn: [],
  }));
  const rule = { id: 'RULE-a', title: '規約', text: '短くする' };
  const template = { id: 'TEMPLATE-a', title: '雛形', text: '日本語で' };
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-a';
    db.projects.push(
      {
        id: 'PROJECT-a',
        name: 'テスト',
        directory: repo,
        records: [...tasks, rule, template],
        tasks,
        links: [],
        checklists: [
          {
            id: 'CHECKLIST-a',
            purpose: 'implementation',
            title: '範囲',
            items: [{ id: 'ITEM-a', text: '確認' }],
          },
        ],
        aiRules: { rules: [rule], templates: [template], instructions: [] },
      },
      {
        id: 'PROJECT-b',
        name: '別件',
        directory: second.repo,
        records: structuredClone(tasks),
        tasks: structuredClone(tasks),
        links: [],
      },
    );
    attachSpec(db.projects[0]);
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const browserContext = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const page = await browserContext.newPage();
  page.setDefaultTimeout(45000);
  t.after(async () => {
    if (!t.passed && !page.isClosed())
      t.diagnostic(
        await page
          .locator('main')
          .innerText({ timeout: 1000 })
          .catch(() => errors.join(' ')),
      );
  });
  const $ = (id) => page.locator('#' + id);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await browserContext.route('**/*', (route) =>
    new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort(),
  );
  // 任意Toolだけをオフにした状態で実装依頼から差分生成まで進める。
  const optional = gateOff ? [] : ['suggest_next_task', 'check_traceability', 'generate_test_cases', 'analyze_spec_change'];
  if (!gateOff) {
    await page.goto(url.origin + '/settings' + url.hash);
    for (const name of optional) await page.locator(':is(#tool-list, #tool-sources) input[value="' + name + '"]').uncheck();
    await page.locator('#save-tools').click();
    await page.locator('#tool-status').getByText(/保存しました/).waitFor();
  }
  const path = '/implementation-chat';
  await page.goto(url.origin + '/ai-settings' + url.hash);
  await page.locator('.menu-toggle').click();
  await page.getByRole('link', { name: '実装チャット' }).click();
  await page
    .locator('#app-nav [aria-current="page"]')
    .filter({ hasText: '実装チャット' })
    .waitFor({state:'attached'});
  const input = $('request');
  const long = '編集依頼です'.repeat(300);
  assert.equal(Buffer.byteLength(long), 5400);
  const initial = long;
  const extra = '再検討します'.repeat(300);
  await input.fill(initial);
  for (const name of optional)
    assert.equal(await page.locator('#sources input[value^="' + name + '"]').count(), 0);
  await $('implement').click();
  assert.doesNotMatch(await $('missing').innerText(), /Tool設定で有効/);
  assert.ok(await $('preview').isDisabled());
  await $('ai').selectOption('Claude');
  const step = key => page.locator('.screen-links a[data-screen="' + key + '"]').click();
  await step('impact');
  await $('files').fill('note.txt');
  await $('tracked').locator('input').check();
  await $('analyze').click();
  await step('chat');
  await $('targets').locator('input').check();
  await $('rules').locator('input').check();
  assert.equal(await input.inputValue(), initial);
  const controls=await browserContext.newPage();
  await controls.goto(url.origin+'/settings'+url.hash);
  const toggle=controls.locator('#tool-list input[value="check_consistency"]');
  const definitions = [
    {taskId:'TASK-a',path:'note.txt',language:'python',exportName:'price',args:[3,2],expected:6},
    {taskId:'TASK-b',path:'math.ts',language:'typescript',exportName:'diff',args:[7,3],expected:4},
    {taskId:'TASK-b',path:'math.js',language:'javascript',exportName:'size',input:[7,3],expected:2},
  ];
  await toggle.waitFor();
  await controls.getByText('候補のテスト実行許可').click();
  await controls.locator('#tool-tests').fill(JSON.stringify([{...definitions[1],path:'math.D.css.TS'}]));
  await controls.locator('#save-tools').click();
  await controls.locator('#tool-status').getByText(/宣言ファイル/).waitFor();
  await controls.reload();
  await toggle.waitFor();
  assert.deepEqual(JSON.parse(await controls.locator('#tool-tests').inputValue()),[]);
  await controls.getByText('候補のテスト実行許可').click();
  await controls.locator('#tool-tests').fill(JSON.stringify(definitions));
  const gate = controls.locator('#tool-list input[value="check_phase_gate"]');
  if (gateOff) await gate.uncheck();
  for(const enabled of [false,true]){
    await toggle.setChecked(enabled);
    const saved=controls.waitForResponse(r=>r.url().endsWith('/api/implementation/tools')&&r.request().method()==='POST');
    await controls.locator('#save-tools').click();
    assert.equal((await saved).status(),200);
    if(!enabled){
      await $('preview').click();
      await $('status').getByText(/check_consistency.*Tool設定/).waitFor();
      assert.ok(await $('confirmation').isHidden());
      assert.equal(calls.length,0);
    }
  }
  await controls.reload();
  await toggle.waitFor();
  assert.deepEqual(JSON.parse(await controls.locator('#tool-tests').inputValue()),definitions);
  if (gateOff) {
    assert.equal(await gate.isChecked(), false);
    await controls.close();
    const listing = page.waitForResponse(r => r.url().endsWith('/api/ai-rules'));
    await page.reload();
    const config = await (await listing).json();
    assert.deepEqual(config.disabledTools, ['check_phase_gate']);
    assert.ok(config.optionalTools.includes('check_phase_gate'));
    await $('workspace').waitFor();
    assert.equal(await $('sources').locator('input[value="check_phase_gate:PROJECT-a"]').count(), 0);
    const rejected = await page.request.post(url.origin + '/api/ai-rules/instructions?consult', {
      headers: { Authorization: 'Bearer ' + url.hash.slice(1), Origin: url.origin },
      data: {
        projectId: 'PROJECT-a', taskId: 'TASK-a', ai: 'Claude', action: 'preview',
        request: '添付の確認', sourceIds: ['check_phase_gate:PROJECT-a'],
      },
    });
    assert.equal(rejected.status(), 409);
    assert.equal((await rejected.json()).consultation.reason, 'disabled');
    assert.equal(calls.length, 0);
    await $('implement').click();
    await input.fill('価格の計算を変更');
    await $('ai').selectOption('Claude');
    await $('targets').locator('input').check();
    await $('rules').locator('input').check();
    assert.equal(await $('missing').innerText(), '');
    assert.ok(await $('preview').isEnabled());
    await $('preview').click();
    await $('payload').waitFor();
    await $('send').click();
    const choice = $('comparison').getByRole('button', { name: '差分生成を確認 C1', exact: true });
    await choice.waitFor();
    await page.locator('#draft:enabled').waitFor();
    // 照合の記録が増えた後に画面へ復帰しても、表示中の候補を作り直さない。
    const card = await choice.elementHandle();
    await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
    await page.locator('#preview:disabled').waitFor();
    await page.locator('#preview:enabled').waitFor();
    assert.ok(await card.isVisible());
    await choice.click();
    await $('payload').waitFor();
    await $('send').click();
    const approval = $('approval');
    await approval.getByRole('button', { name: /取り込む/ }).click();
    await approval.getByText(/保留 2 ブロック/).waitFor();
    // 取込後に提案だけを切り替えても、再照合せず表示中の案を承認できる。
    const switches = await browserContext.newPage();
    for (const enabled of [false, true, false]) {
      await switches.goto(url.origin + '/settings' + url.hash);
      await switches.locator('#tool-list input[value="suggest_next_task"]').setChecked(enabled);
      const saved = switches.waitForResponse(
        (r) => r.url().endsWith('/api/implementation/tools') && r.request().method() === 'POST',
      );
      await switches.locator('#save-tools').click();
      assert.equal((await saved).status(), 200);
      await switches.reload();
      const box = switches.locator('#tool-list input[value="suggest_next_task"]');
      await box.waitFor();
      assert.equal(await box.isChecked(), enabled);
    }
    await switches.close();
    for (const box of await approval.locator('input[type=checkbox]').all()) await box.check();
    await approval.getByRole('button', { name: /選択分を承認/ }).click();
    await approval.getByText('すべて適用済み').waitFor();
    const project = readProjects(c).projects[0];
    const change = project.records.find(row => row.id.startsWith('CHANGE-'));
    assert.equal(change.status, 'applied');
    assert.equal(change.approvals[0].blocks.length, 2);
    assert.equal(change.approvals[0].testReceipt.status, 'passed');
    assert.deepEqual(project.toolSettings.disabled, ['check_phase_gate']);
    assert.equal(calls.length, 2);
    assert.doesNotMatch(JSON.stringify(calls), /check_phase_gate|完了チェック/);
    const applied = original.replace('x +', 'x *').replace('        y)', '        2)');
    assert.deepEqual(state(), [before[0], applied, applied]);
    assert.deepEqual(errors, []);
    return;
  }
  await controls.close();
  // 履歴のある検証環境では旧画面の2ファイルだけを差し替える。共通JSは現行版。
  const previousCommit = 'f7a23ffa0eeb9b7a43e71c083c54227fefacc7d6';
  let assets;
  try {
    assets = ['implementation-chat.html', 'ui.js'].map((file) =>
      execFileSync('git', ['show', previousCommit + ':front/pages/implementation-chat/' + file], {
        stdio: 'pipe',
      }),
    );
  } catch {
    t.diagnostic('旧画面のコミットがないため、旧画面の差し替えのみ省略');
  }
  if (assets) {
    const oldPage = await browserContext.newPage();
    await oldPage.route(url.origin + path, (r) =>
      r.fulfill({ body: assets[0], contentType: 'text/html; charset=utf-8' }),
    );
    await oldPage.route('**/static/pages/implementation-chat/ui.js', (r) =>
      r.fulfill({ body: assets[1], contentType: 'text/javascript; charset=utf-8' }),
    );
    await oldPage.goto(url.origin + path + url.hash);
    await oldPage.locator('#request').fill('旧依頼');
    await oldPage.locator('#ai').selectOption('Claude');
    await oldPage.locator('#targets input').check();
    await oldPage.locator('#rules input').check();
    const refused = oldPage.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().includes('/api/ai-rules/instructions'),
    );
    await oldPage.locator('#preview').click();
    const response = await refused;
    assert.equal(new URL(response.url()).search, '?chat');
    assert.equal(response.status(), 409);
    assert.equal(response.request().postDataJSON().chatStage, undefined);
    assert.equal(await oldPage.locator('#confirmation').isHidden(), true);
    assert.deepEqual(readProjects(c).projects[0].aiResults ?? [], []);
    assert.equal(calls.length, 0);
    assert.deepEqual(state(), before);
    await oldPage.close();
  }
  await input.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
  assert.ok(await $('confirmation').isHidden());
  await input.press('Control+Enter');
  assert.ok(Number.isSafeInteger(readProjects(c).selectionRevision));
  await $('payload').waitFor();
  const expected = JSON.parse(await $('payload').textContent());
  assert.equal(calls.length, 0);
  await $('limit').fill('99');
  assert.ok(await $('confirmation').isHidden());
  assert.equal(await $('preview').innerText(), '送信内容を確認');
  await $('preview').press('Enter');
  await $('payload').waitFor();
  assert.match(await $('stage').innerText(), /意味照合/);
  assert.equal(await $('send').innerText(), 'Claude に送信');
  assert.equal(calls.length, 0);
  const confirmed = JSON.parse(await $('payload').textContent());
  const instructions = url.origin + '/api/ai-rules/instructions';
  const post = async (route, data, status = 409) => {
    const response = await page.request.post(instructions + route, {
      headers: { Authorization: 'Bearer ' + url.hash.slice(1), Origin: url.origin },
      data,
    });
    assert.equal(response.status(), status);
    return response.json();
  };
  const plain = {
    action: 'preview',
    projectId: 'PROJECT-a',
    taskId: 'TASK-a',
    ai: 'Claude',
    ruleIds: [rule.id],
    templateId: template.id,
    request: '経路の確認',
    policy: { allowedPaths: ['note.txt'], deniedPaths: [], maxLines: 99, maxFiles: 1 },
  };
  const chat = { ...plain, chatStage: 'compare', targetPaths: ['note.txt'] };
  await post('?chat', plain);
  for (const field of ['chatStage', 'comparisonId', 'candidateId', 'evidenceRequired'])
    await post('', { ...plain, [field]: 'unexpected' });
  const ordinary = (await post('', plain, 200)).previewId;
  const scoped = (await post('?chat', chat, 200)).previewId;
  assert.notEqual(ordinary, scoped);
  const direct = {
    ...plain,
    action: 'providerPreview',
    previewId: ordinary,
    targetPaths: chat.targetPaths,
  };
  const compare = { ...chat, action: 'providerPreview', previewId: scoped };
  await post('', { ...direct, previewId: scoped });
  await post('?chat', { ...compare, previewId: ordinary });
  await post('?chat', { ...compare, chatStage: 'generate' });
  const ordinaryCheck = await post('', direct, 200);
  const chatCheck = await post('?chat', compare, 200);
  await post('', {
    ...direct,
    action: 'send',
    approved: true,
    confirmation: chatCheck.confirmation,
  });
  await post('?chat', {
    ...compare,
    action: 'send',
    approved: true,
    confirmation: ordinaryCheck.confirmation,
  });
  await post('?chat', {
    ...direct,
    action: 'send',
    approved: true,
    confirmation: ordinaryCheck.confirmation,
  });
  await post('', {
    ...compare,
    action: 'send',
    approved: true,
    confirmation: chatCheck.confirmation,
  });
  assert.deepEqual(readProjects(c).projects[0].aiResults ?? [], []);
  assert.equal(calls.length, 0);
  assert.deepEqual(state(), before);
  await $('send').click();
  await $('comparison')
    .getByText(/矛盾なし/)
    .waitFor();
  assert.equal(calls.length, 1);
  assert.equal(await $('comparison').locator('article').count(), 2);
  await $('comparison').getByRole('button', { name: '差分生成を確認 C1', exact: true }).press('Space');
  await $('payload').waitFor();
  const selected = JSON.parse(await $('payload').textContent());
  assert.doesNotMatch(
    JSON.stringify(selected),
    /別案の表現|原本を送信しない|selectionRevision|snapshot/,
  );
  assert.equal(calls.length, 1);
  await $('send').click();
  await $('history').getByText(/成功/).waitFor();
  await $('history').getByText(/必須項目に合格/).waitFor();
  const project = () => readProjects(c).projects[0];
  const [, result] = project().aiResults;
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], selected);
  assert.equal(result.evidenceRequired, true);
  assert.equal(result.toolReport.results.find((r)=>r.name==='run_tests').status,'passed');
  assert.doesNotMatch(JSON.stringify(calls),/math\.ts|math\.js|exportName/);
  assert.notDeepEqual(calls[0], expected);
  assert.deepEqual(calls[0], confirmed);
  assert.doesNotMatch(JSON.stringify(calls), /suggest_next_task|check_traceability|generate_test_cases|analyze_spec_change|先行タスクなし|対応表/);
  assert.ok(calls[0].messages[0].content.includes(initial));
  assert.ok(JSON.stringify(calls[0]).includes('99'));
  assert.deepEqual(state(), before);
  assert.equal(await $('history').locator('img').count(), 0);
  const approval = $('approval');
  await approval.getByText('AI 結果 ' + result.resultId).waitFor();
  await approval.getByRole('button', { name: /取り込む/ }).click();
  await approval.getByText(/保留 2 ブロック/).waitFor();
  for (const details of await approval.locator('details').all()) {
    await details.locator('summary').click();
    assert.match(await details.innerText(), /仕様 SPEC-a/);
    assert.match(await details.innerText(), /観点 CHECKLIST-a/);
    assert.match(await details.innerText(), /規約 RULE-a/);
    assert.equal(await details.locator('table').count(), 2);
  }
  assert.equal(await approval.locator('details[open]').count(), 2);
  assert.deepEqual(state(), before);
  const boxes = approval.locator('input[type=checkbox]');
  const change = () =>
    project().records.find((r) => r.resultId === result.resultId && r.id.startsWith('CHANGE-'));
  assert.equal(change().instructionId, result.instructionId);
  await page.route('**/api/state', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), gitRoot: second.repo },
    });
  });
  await $('reload').click();
  await approval.getByText(/照合できない/).waitFor();
  assert.ok(await boxes.first().isDisabled());
  assert.deepEqual(state(), before);
  await page.unroute('**/api/state');
  await $('reload').click();
  await approval.getByText(/保留 2 ブロック/).waitFor();
  const accepted = page.waitForRequest((request) =>
    request.url().endsWith('/api/implementation/apply'),
  );
  await boxes.first().check();
  await approval.getByRole('button', { name: /選択分を承認/ }).click();
  const displayed = (await accepted).postDataJSON();
  await approval.getByText(/保留 1 ブロック/).waitFor();
  const partial = original.replace('x +', 'x *');
  assert.deepEqual(state(), [before[0], partial, partial]);
  assert.equal(change().blocks.length, 1);
  assert.equal(change().approvals.length, 1);
  const saved = change();
  assert.equal(saved.approvals[0].testReceipt.status,'passed');
  const applyRemaining = () =>
    page.request.post(url.origin + '/api/implementation/apply', {
      headers: { Authorization: 'Bearer ' + url.hash.slice(1), Origin: url.origin },
      data: {
        projectId: 'PROJECT-a',
        taskId: 'TASK-a',
        changeId: saved.id,
        digest: saved.digest,
        approved: true,
        blockIds: [saved.blocks[0].id],
        gitRoot: displayed.gitRoot,
        selectionRevision: displayed.selectionRevision,
      },
    });
  assert.ok(await boxes.first().isEnabled());
  const previous = project();
  for (const edit of [
    (p) => {
      p.documents[0].content += '\n末尾の変更を禁止';
    },
    (p) => {
      delete p.aiResults.at(-1).evidenceRequired;
    },
    (p) => {
      delete p.aiResults[0].snapshot;
    },
    (p) => {
      p.aiResults[0].candidateId = 'C2';
    },
  ]) {
    updateProjects(c, (db) => edit(db.projects[0]));
    assert.equal((await applyRemaining()).status(), 409);
    assert.deepEqual(state(), [before[0], partial, partial]);
    assert.deepEqual(change(), saved);
    updateProjects(c, (db) => {
      db.projects[0] = structuredClone(previous);
    });
  }
  const other = await page.context().newPage();
  await other.goto(url.origin + '/ai-settings' + url.hash);
  for (const [id, name] of [
    ['PROJECT-b', '別件'],
    ['PROJECT-a', 'テスト'],
  ]) {
    await Promise.all([
      other.waitForEvent('load'),
      other.locator('#app-project').selectOption(id),
    ]);
    await $('project').getByText(name).waitFor();
  }
  await other.close();
  await $('implement').click();
  await approval.getByText(/承認保留中/).waitFor();
  assert.ok(await boxes.first().isDisabled());
  const denied = await applyRemaining();
  assert.equal(denied.status(), 409);
  assert.deepEqual(state(), [before[0], partial, partial]);
  assert.equal(change().approvals.length, 1);
  await $('ai').selectOption('Claude');
  await step('chat');
  await $('rules').locator('input').check();
  await $('history')
    .getByRole('button', { name: /追加指示/ })
    .click();
  await input.fill(extra);
  assert.match(await $('context').inputValue(), /冒頭/);
  await step('impact');
  await $('analyze').click();
  await step('chat');
  await $('status')
    .getByText(/分析しました/)
    .waitFor();
  await $('targets').locator('input').check();
  await $('preview').click();
  await $('payload').waitFor();
  const payload = await $('payload').textContent();
  assert.match(payload, /冒頭/);
  assert.ok(payload.includes(extra));
  assert.ok(!payload.includes(long));
  assert.doesNotMatch(JSON.parse(payload).messages[0].content, /diff --git|対象を修正/);
  assert.equal(calls.length, 2);
  await $('send').click();
  await $('history')
    .getByText(/送信失敗/)
    .waitFor();
  assert.equal(await input.inputValue(), extra);
  await input.fill('変更'.repeat(23000));
  await $('preview').click();
  await $('status')
    .getByText(/128 KiB/)
    .waitFor();
  assert.ok(await $('confirmation').isHidden());
  page.once('dialog', dialog => dialog.dismiss());
  await $('task').selectOption('TASK-b');
  assert.equal(await $('task').inputValue(), 'TASK-a');
  assert.ok(await input.inputValue());
  page.once('dialog', dialog => dialog.accept());
  await $('task').selectOption('TASK-b');
  await $('history')
    .getByText(/履歴はありません/)
    .waitFor();
  assert.equal(await input.inputValue(), '');
  assert.equal(await $('approval').textContent(), '');
  await $('task').selectOption('TASK-a');
  await $('history').getByText(/成功/).waitFor();
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  page.once('dialog', dialog => dialog.accept());
  await $('app-project').selectOption('PROJECT-b');
  await $('project').getByText('別件').waitFor();
  await $('history')
    .getByText(/履歴はありません/)
    .waitFor();
  assert.equal(await $('approval').textContent(), '');
  assert.equal(calls.length, 3);
  assert.deepEqual(errors, []);
}
