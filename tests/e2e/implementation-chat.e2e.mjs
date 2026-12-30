import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { setup, git } from '../helpers/review.mjs';
import { reply } from '../helpers/ai-provider.mjs';
import { answer, clear, attachSpec } from '../helpers/chat-candidates.mjs';
import { context } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { server } from '../../app/server/web.mjs';

test('実装チャットは確認した範囲だけ送信し、同じ結果の部分承認・追加指示と案件切替を分離する', async (t) => {
  const original = 'one\n2\n3\n4\n5\n6\n7\n8\n9\nten\n';
  const { repo, file } = setup(t, 'note.txt', original);
  const second = setup(t);
  const c = context(repo);
  const state = () => [
    git(repo, 'rev-parse', 'HEAD'),
    git(repo, 'show', ':note.txt'),
    readFileSync(file, 'utf8'),
  ];
  const before = state();
  writeFileSync(file, original.replace('one', 'first').replace('ten', 'last'));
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
  t.after(() => srv.close());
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
  const path = '/implementation-chat';
  const asset = (name) => new URL('../../front/pages/implementation-chat/' + name, import.meta.url);
  const deployed = readFileSync(
    new URL('../../app/server/web.mjs', import.meta.url),
    'utf8',
  ).includes('implementation-chat');
  if (!deployed) {
    for (const [route, name, contentType] of [
      [path, 'implementation-chat.html', 'text/html'],
      ['/static/pages/implementation-chat/ui.js', 'ui.js', 'text/javascript'],
      ['/static/pages/implementation-chat/ui.css', 'ui.css', 'text/css'],
    ])
      await page.route(url.origin + route, (r) =>
        r.fulfill({ body: readFileSync(asset(name)), contentType }),
      );
  }
  const nav =
    deployed &&
    readFileSync(new URL('../../front/layouts/nav.js', import.meta.url), 'utf8').includes(path);
  if (nav) {
    await page.goto(url.origin + '/ai-settings' + url.hash);
    await page.getByRole('link', { name: '実装チャット' }).click();
    await page
      .locator('#app-nav [aria-current="page"]')
      .filter({ hasText: '実装チャット' })
      .waitFor();
  } else await page.goto(url.origin + path + url.hash);
  const input = $('request');
  const supportsLong =
    existsSync(new URL('../../app/server/request-size.mjs', import.meta.url)) &&
    readFileSync(new URL('../../app/server/ai-rules.mjs', import.meta.url), 'utf8').includes(
      'instructionLimit',
    );
  const long = '編集依頼です'.repeat(300);
  assert.equal(Buffer.byteLength(long), 5400);
  const initial = supportsLong ? long : '対象を修正\n実行しない';
  const extra = supportsLong ? '再検討します'.repeat(300) : '別の表現に変更';
  await input.fill(initial);
  assert.ok(await $('preview').isDisabled());
  await $('ai').selectOption('Claude');
  const step = key => page.locator('.screen-links a[data-screen="' + key + '"]').click();
  await step('impact');
  await $('files').fill('note.txt');
  await $('analyze').click();
  await step('chat');
  await $('targets').locator('input').check();
  await $('rules').locator('input').check();
  assert.equal(await input.inputValue(), initial);
  // 履歴のある検証環境では旧画面の2ファイルだけを差し替える。共通JSは現行版。
  const previous = 'f7a23ffa0eeb9b7a43e71c083c54227fefacc7d6';
  let assets;
  try {
    assets = ['implementation-chat.html', 'ui.js'].map((file) =>
      execFileSync('git', ['show', previous + ':front/pages/implementation-chat/' + file], {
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
  if (
    !existsSync(new URL('../../app/services/consistency/chat-evidence.mjs', import.meta.url)) ||
    !Number.isSafeInteger(readProjects(c).selectionRevision)
  ) {
    await $('status')
      .getByText(/未導入|検査不能/)
      .waitFor();
    assert.equal(calls.length, 0);
    assert.ok(await $('confirmation').isHidden());
    return;
  }
  await $('payload').waitFor();
  const expected = JSON.parse(await $('payload').textContent());
  assert.equal(calls.length, 0);
  await $('limit').fill('99');
  assert.ok(await $('confirmation').isHidden());
  await $('preview').click();
  await $('payload').waitFor();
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
  await $('comparison').getByRole('button', { name: /C1/ }).click();
  await $('payload').waitFor();
  const selected = JSON.parse(await $('payload').textContent());
  assert.doesNotMatch(
    JSON.stringify(selected),
    /別案の表現|原本を送信しない|selectionRevision|snapshot/,
  );
  assert.equal(calls.length, 1);
  await $('send').click();
  await $('history').getByText(/成功/).waitFor();
  const project = () => readProjects(c).projects[0];
  const [, result] = project().aiResults;
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], selected);
  assert.equal(result.evidenceRequired, true);
  assert.notDeepEqual(calls[0], expected);
  assert.deepEqual(calls[0], confirmed);
  assert.ok(calls[0].messages[0].content.includes(initial));
  assert.ok(JSON.stringify(calls[0]).includes('99'));
  assert.deepEqual(state(), before);
  assert.equal(await $('history').locator('img').count(), 0);
  const component =
    deployed && existsSync(new URL('../../front/shared/chat-approval.js', import.meta.url));
  const evidenceApproval = existsSync(
    new URL('../../app/services/review/chat-evidence.mjs', import.meta.url),
  );
  if (component) {
    const approval = $('approval');
    await approval.getByText('AI 結果 ' + result.resultId).waitFor();
    await approval.getByRole('button', { name: /取り込む/ }).click();
    await approval.getByText(/保留 2 ブロック/).waitFor();
    if (evidenceApproval) {
      for (const details of await approval.locator('details').all()) {
        await details.locator('summary').click();
        assert.match(await details.innerText(), /仕様 SPEC-a/);
        assert.match(await details.innerText(), /観点 CHECKLIST-a/);
        assert.match(await details.innerText(), /規約 RULE-a/);
        assert.equal(await details.locator('table').count(), 2);
      }
      assert.equal(await approval.locator('details[open]').count(), 2);
    }
    assert.deepEqual(state(), before);
    const boxes = approval.locator('input[type=checkbox]');
    const change = () =>
      project().records.find((r) => r.resultId === result.resultId && r.id.startsWith('CHANGE-'));
    assert.equal(change().instructionId, result.instructionId);
    if (existsSync(new URL('../../app/services/projects/git-selection.mjs', import.meta.url))) {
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
      const partial = original.replace('one', 'first');
      assert.deepEqual(state(), [before[0], partial, partial]);
      assert.equal(change().blocks.length, 1);
      assert.equal(change().approvals.length, 1);
      if (evidenceApproval) {
        const saved = change();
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
        await approval.getByText(/承認保留中/).waitFor();
        assert.ok(await boxes.first().isDisabled());
        const denied = await applyRemaining();
        assert.equal(denied.status(), 409);
        assert.deepEqual(state(), [before[0], partial, partial]);
        assert.equal(change().approvals.length, 1);
        await $('ai').selectOption('Claude');
        await step('chat');
        await $('rules').locator('input').check();
      }
    } else assert.ok(await boxes.first().isDisabled());
  } else
    await $('approval')
      .getByText(/承認できません/)
      .waitFor();
  await $('history')
    .getByRole('button', { name: /追加指示/ })
    .click();
  await input.fill(extra);
  assert.match(await $('context').inputValue(), /冒頭/);
  if (state()[1] !== before[1]) {
    await step('impact');
    await $('analyze').click();
    await step('chat');
    await $('status')
      .getByText(/分析しました/)
      .waitFor();
    await $('targets').locator('input').check();
  }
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
  if (supportsLong) {
    await input.fill('変更'.repeat(23000));
    await $('preview').click();
    await $('status')
      .getByText(/128 KiB/)
      .waitFor();
    assert.ok(await $('confirmation').isHidden());
  }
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
});
