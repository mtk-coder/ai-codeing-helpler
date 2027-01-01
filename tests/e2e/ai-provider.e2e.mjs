import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { reply } from '../helpers/ai-provider.mjs';
import { setup, git } from '../helpers/review.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { context } from '../../app/integrations/git.mjs';
import { createId } from '../../app/core/trace.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { server } from '../../app/server/web.mjs';

test('タスクAPI発行IDで秘密を除外し、Claudeに一度だけ送信して実装支援に取り込む', async (t) => {
  const { repo, file } = setup(t);
  const c = context(repo);
  const secret = 'sk-' + 'synthetic-only-12345678';
  writeFileSync(join(repo, 'extra.txt'), 'const value = "' + secret + '";');
  writeFileSync(join(repo, 'blocked.txt'), 'excluded');
  git(repo, 'add', 'extra.txt', 'blocked.txt');
  const original = process.env.ANTHROPIC_API_KEY;
  const key = 'synthetic-value';
  process.env.ANTHROPIC_API_KEY = key;
  t.after(() => {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  });
  let url;
  const calls = [];
  const logs = [];
  for (const method of ['log', 'warn', 'error'])
    t.mock.method(console, method, (...args) => {
      logs.push(args);
      if (String(args[0]).startsWith('Dashboard: ')) url = new URL(args[0].split('Dashboard: ')[1]);
    });
  const http = globalThis.fetch;
  const mock = createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    calls.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.end(await reply().text());
  });
  mock.listen(0, '127.0.0.1');
  t.after(() => mock.close());
  await once(mock, 'listening');
  t.mock.method(globalThis, 'fetch', (endpoint, options) => {
    assert.equal(endpoint, 'https://api.anthropic.com/v1/messages');
    return http('http://127.0.0.1:' + mock.address().port, options);
  });
  const srv = server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const projectId = createId('PROJECT');
  const planId = createId('PLAN');
  const checklistId = createId('CHECKLIST');
  const itemId = createId('ITEM');
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
    db.projects.push({
      id: projectId,
      name: 'テスト',
      directory: repo,
      records: [{ id: planId, title: '計画', specIds: [] }],
      links: [],
      plans: [{ id: planId, title: '計画', steps: [], specIds: [] }],
      checklists: [
        {
          id: checklistId,
          purpose: 'implementation',
          title: '確認',
          items: [{ id: itemId, text: '範囲' }],
        },
      ],
    });
  });
  const post = async (path, body, status = 200) => {
    const response = await http(new URL('/api/' + path, url), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + url.hash.slice(1),
        Origin: url.origin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ projectId, ...body }),
    });
    const json = await response.json();
    for (const value of [secret, key]) assert.ok(!JSON.stringify(json).includes(value));
    assert.equal(response.status, status);
    return json;
  };
  const {
    tasks: [{ id: taskId }],
  } = await post('tasks', { action: 'create', title: '編集', planId });
  assert.match(taskId, /^TASK-[0-9a-f-]{36}$/);
  const { id: rule } = await post('ai-rules', {
    action: 'create',
    kind: 'RULE',
    title: '規約',
    text: '短くする',
  });
  const { id: templateId } = await post('ai-rules', {
    action: 'create',
    kind: 'TEMPLATE',
    title: '雛形',
    text: '日本語で',
  });
  await post('implementation/impact', {
    taskId,
    targets: [{ file: 'note.txt' }, { file: 'extra.txt' }, { file: 'blocked.txt' }],
  });
  const path = 'ai-rules/instructions';
  const draft = {
    action: 'preview',
    taskId,
    ai: 'Claude',
    ruleIds: [rule],
    templateId,
    request: '変更',
    policy: { allowedPaths: ['note.txt', 'extra.txt'], deniedPaths: [], maxFiles: 2, maxLines: 10 },
  };
  const link = readProjects(c).projects[0].links.find((l) => l.toId === taskId);
  updateProjects(c, (db) => {
    db.projects[0].links = db.projects[0].links.filter((l) => l.toId !== taskId);
  });
  await post(path, draft, 409);
  updateProjects(c, (db) => db.projects[0].links.push(link));
  const { previewId } = await post(path, draft);
  const review = { ...draft, action: 'providerPreview', previewId, targetPaths: ['note.txt'] };
  const { confirmation } = await post(path, review);
  const send = { ...review, action: 'send', approved: true, confirmation };
  const originalProject = readProjects(c).projects[0];
  for (const mutate of [
    (p) => {
      p.plans = [];
      p.records = p.records.filter((r) => r.id !== planId);
    },
    (p) => {
      p.plans = [];
    },
    (p) => {
      p.records = p.records.filter((r) => r.id !== planId);
    },
    (p) => {
      p.plans[0].id = createId('PLAN');
    },
    (p) => {
      p.records[0].title = '別計画';
    },
    (p) => {
      p.links.find((l) => l.toId === taskId).fromId = createId('PLAN');
    },
    (p) => {
      p.tasks[0].planId = createId('PLAN');
    },
  ]) {
    updateProjects(c, (db) => mutate(db.projects[0]));
    await post(path, send, 409);
    assert.equal(calls.length, 0);
    assert.equal(readProjects(c).projects[0].aiRules.instructions.length, 0);
    updateProjects(c, (db) => {
      db.projects[0] = originalProject;
    });
  }
  for (const field of ['allowedPaths', 'deniedPaths']) {
    const policy = { ...draft.policy, [field]: [...draft.policy[field], 'src/' + secret + '.txt'] };
    for (const body of [
      draft,
      review,
      send,
      { ...draft, action: 'record', previewId },
      { ...draft, action: 'record' },
      { ...draft, action: 'send', approved: true },
    ]) {
      const { error } = await post(path, { ...body, policy }, 409);
      assert.match(error, /秘密/);
    }
  }
  await post(path, { ...review, targetPaths: [secret] }, 409);
  await post(path, { ...review, targetPaths: ['extra.txt'] }, 409);
  await post(path, { ...send, targetPaths: ['extra.txt'] }, 409);
  for (const request of [secret, taskId, createId('TASK')]) {
    await post(path, { ...draft, request }, 409);
    await post(path, { ...send, request }, 409);
  }
  for (const ai of ['Codex', 'Claude']) {
    const manual = { ...draft, ai };
    const verified = await post(path, manual);
    for (const request of [secret, taskId, 'タスク ' + taskId + ' 編集']) {
      await post(path, { ...manual, request }, 409);
      await post(path, { ...manual, action: 'record', request }, 409);
      await post(
        path,
        { ...manual, action: 'record', request, previewId: verified.previewId },
        409,
      );
    }
  }
  assert.equal(calls.length, 0);
  assert.equal(readProjects(c).projects[0].aiRules.instructions.length, 0);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 740 } });
  page.setDefaultTimeout(10000);
  const $ = (id) => page.locator('#' + id);
  const leaks = [];
  page.on('request', (request) => {
    if (
      new URL(request.url()).origin !== url.origin ||
      JSON.stringify([request.url(), request.headers(), request.postData()]).includes(key)
    )
      leaks.push(request.method());
  });
  await post('ai-rules', { action: 'setTaskRules', taskId, ruleIds: [rule] });
  await page.goto(url.origin + '/ai-rules.html' + url.hash);
  await $('ai').selectOption('Claude');
  assert.ok(await page.locator('#rules input').isChecked());
  assert.match(await $('reason').innerText(), /タスクの初期値/);
  await $('allowed').fill('note.txt\nblocked.txt\nlocal.txt');
  await $('denied').fill('BLOCKED.txt');
  await $('request').fill('変更');
  await $('generate').click();
  const box = page.locator('#targets input');
  await box.waitFor();
  assert.equal(await box.count(), 1);
  assert.ok(!(await box.isChecked()));
  await box.check();
  await $('prepare').click();
  await $('payload').waitFor();
  assert.equal(calls.length, 0);
  await box.uncheck();
  assert.ok(await $('outgoing').isHidden());
  await box.check();
  await $('prepare').click();
  await $('payload').waitFor();
  const payload = JSON.parse(await $('payload').inputValue());
  assert.match(JSON.stringify(payload), /initial/);
  assert.doesNotMatch(JSON.stringify(payload), /blocked|local.txt|synthetic-value/i);
  await $('deliver').dblclick();
  await page.locator('#history summary').filter({ hasText: /成功/ }).waitFor();
  assert.deepEqual(calls, [payload]);
  assert.ok(payload.messages[0].content.includes(taskId));
  await page.locator('#history summary').click();
  assert.match(await page.locator('#history textarea').last().inputValue(), /<img src=x>/);
  assert.equal(await page.locator('#history img').count(), 0);
  const reviewUrl = new URL(await $('review').getAttribute('href'), url);
  assert.ok(reviewUrl.hash === url.hash);
  assert.equal(reviewUrl.pathname, '/review');
  assert.equal(reviewUrl.searchParams.get('view'), 'proposal');
  assert.equal(reviewUrl.searchParams.get('taskId'), taskId);
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  const project = readProjects(c).projects[0];
  const [stored] = project.aiRules.instructions;
  assert.deepEqual(stored.ruleIds, [rule]);
  assert.match(stored.instruction, /短くする/);
  assert.equal(payload.messages[0].content.split('\n\n対象ファイル\n')[0], stored.instruction);
  assert.equal(project.aiResults.length, 1);
  const [{ resultId, instructionId }] = project.aiResults;
  if (existsSync(new URL('../../app/services/review/ai-result.mjs', import.meta.url))) {
    await $('review').click();
    await $('checklist').selectOption(checklistId);
    await $('ai-result').selectOption(resultId);
    const proposed = page.waitForResponse((r) => r.url().endsWith('/api/implementation/propose'));
    await $('import-result').click();
    const response = await proposed;
    assert.equal(response.status(), 200);
    const change = await response.json();
    assert.equal(change.resultId, resultId);
    assert.equal(change.instructionId, instructionId);
    assert.equal(change.taskId, taskId);
    await page.locator('#ai-review').getByText(/直接送信の結果は参照専用/).waitFor();
    assert.equal(await page.locator('#ai-review input, #ai-review button').count(), 0);
    assert.equal(readFileSync(file, 'utf8'), 'initial\n');
  }
  assert.equal(calls.length, 1);
  for (const value of [secret, key])
    assert.ok(!JSON.stringify([logs, readProjects(c), calls]).includes(value));
  const manual = { ...draft, ai: 'Codex', request: '手渡しの確認' };
  const preview = await post(path, manual);
  const saved = await post(path, { ...manual, action: 'record', previewId: preview.previewId });
  assert.ok(saved.instruction.includes(taskId));
  const legacyId = createId('INSTRUCTION');
  // 旧版は手動指示本文にも禁止パスを書き込んでいた。正常な指示だけを表示する。
  updateProjects(c, (db) => {
    const stored = db.projects[0].aiRules.instructions;
    const legacy = structuredClone(stored[0]);
    legacy.id = createId('INSTRUCTION');
    legacy.policy.deniedPaths.push(secret);
    legacy.instruction += '\n禁止 ' + JSON.stringify(legacy.policy.deniedPaths);
    stored.push(legacy);
    stored.push({
      ...saved,
      id: legacyId,
      instruction: saved.instruction.replace(manual.request, secret),
    });
  });
  const before = readFileSync(join(c.dir, 'projects.json'));
  const history = page.waitForResponse((r) => r.url().includes('/api/ai-rules/instructions?'));
  if (new URL(page.url()).pathname === '/ai-rules.html') await page.reload();
  else await page.goto(url.origin + '/ai-rules.html' + url.hash);
  const visible = await (await history).json();
  assert.ok(!JSON.stringify(visible).includes(secret));
  assert.equal(visible.hiddenCount, 2);
  assert.ok(
    visible.instructions.some((i) => i.id === saved.id && i.instruction === saved.instruction),
  );
  await $('history')
    .getByText(/非表示にしました/)
    .waitFor();
  assert.equal(await page.locator('#history summary').count(), 2);
  if (existsSync(new URL('../../app/services/review/ai-result.mjs', import.meta.url))) {
    await post(
      'implementation/propose',
      {
        taskId,
        instructionId: legacyId,
        checklistId,
        patch: JSON.parse(project.aiResults[0].text).patch,
        annotations: [{ itemId, reason: '確認' }],
      },
      409,
    );
  }
  assert.ok(!JSON.stringify(logs).includes(secret));
  assert.ok(readFileSync(join(c.dir, 'projects.json')).equals(before));
  assert.equal(calls.length, 1);
  assert.deepEqual(leaks, []);
});
