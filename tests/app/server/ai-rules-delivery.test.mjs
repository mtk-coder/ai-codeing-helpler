import test from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../../helpers/review.mjs';
import assert from 'node:assert/strict';
import { fixture, reply, answer } from '../../helpers/ai-provider.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import {
  assertAiResultCurrent,
  assertAiInstructionCurrent,
  instructionVersion,
  getAiResult,
  listAiResults,
} from '../../../app/core/ai-results.mjs';
import { handle } from '../../../app/server/ai-rules.mjs';
import { handle as tasks } from '../../../app/server/tasks.mjs';
import { digest } from '../../../app/core/patch.mjs';

test('送信予約と応答は元の作業先に固定し、多重送信・古い規約と版を拒否', async (t) => {
  const { c, input } = fixture(t);
  const key = 'synthetic-value';
  const original = process.env.ANTHROPIC_API_KEY;
  t.after(() => {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  });
  delete process.env.ANTHROPIC_API_KEY;
  const url = new URL('http://local/api/ai-rules/instructions?taskId=TASK-a');
  const deferred = Promise.withResolvers();
  const calls = [];
  const api = (
    body,
    request = async (_, init) => {
      calls.push(init.body);
      return deferred.promise;
    },
  ) => handle({ c, url, method: body ? 'POST' : 'GET', body }, undefined, undefined, request);
  const project = () => readProjects(c).projects[0];
  const previewId = api({ ...input, action: 'preview' }).previewId;
  const prepare = { ...input, previewId, targetPaths: ['note.txt'], action: 'providerPreview' };
  const preview = api(prepare);
  assert.equal(calls.length, 0);
  assert.doesNotMatch(JSON.stringify(preview), /blocked|local.txt|excluded|hidden/i);
  const send = { ...prepare, action: 'send', approved: true, confirmation: preview.confirmation };
  assert.throws(() => api(send), /未設定/);
  process.env.ANTHROPIC_API_KEY = key;
  assert.throws(() => api(send), /再確認/);
  send.confirmation = api(prepare).confirmation;
  assert.throws(() => api({ ...send, approved: false }));
  assert.throws(() => api({ ...send, confirmation: 'stale' }));
  assert.throws(() => api({ ...send, projectId: 'PROJECT-b' }));
  assert.throws(() => api({ ...send, ai: 'Codex' }));
  const mutate = (fn) => updateProjects(c, (db) => fn(db.projects[0]));
  for (const name of [
    'get_template',
    'get_files',
    'get_task',
    'get_rules',
    'get_viewpoints',
    'search_spec',
  ]) {
    mutate((p) => {
      p.toolSettings = { disabled: [name], revision: 1, tests: [] };
    });
    assert.throws(() => api(send), /Tool設定/);
  }
  mutate((p) => {
    p.toolSettings = { disabled: [], revision: 2, tests: [] };
  });
  assert.throws(() => api(send), /再確認/);
  mutate((p) => {
    delete p.toolSettings;
  });
  mutate((p) => (p.aiRules.rules[0].text = '改訂'));
  assert.throws(() => api(send), /再確認/);
  mutate((p) => (p.aiRules.rules[0].text = '短くする'));
  mutate((p) => (p.impacts[input.taskId].id = 'IMPACT-b'));
  assert.throws(() => api(send), /再確認/);
  mutate((p) => (p.impacts[input.taskId].id = 'IMPACT-a'));
  assert.equal(calls.length, 0);
  const pending = api(send);
  assert.deepEqual(calls, [JSON.stringify(preview.payload)]);
  assert.equal(api().results[0].status, 'pending');
  assert.deepEqual(listAiResults(project(), input.taskId), []);
  assert.throws(() => api(send), /手続き済み/);
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-b';
  });
  deferred.resolve(reply());
  const { resultId, status } = await pending;
  assert.equal(status, 'success');
  assert.deepEqual(api().results, []);
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-a';
  });
  assert.throws(() => api(send), /手続き済み/);
  assert.equal(calls.length, 1);
  assertAiResultCurrent(project(), resultId);
  const row = getAiResult(project(), resultId);
  assert.deepEqual(JSON.parse(row.text), answer);
  assert.deepEqual(row.targetPaths, ['note.txt']);
  mutate((p) => p.records.push({ id: 'CHANGE-a', resultId }));
  assert.deepEqual(api().results[0].changeIds, ['CHANGE-a']);
  assert.ok(!JSON.stringify(project()).includes(key));
  mutate((p) => (p.aiRules.rules[0].text = '改訂'));
  assert.throws(() => assertAiResultCurrent(project(), resultId));
  const next = { ...prepare, previewId: api({ ...input, action: 'preview' }).previewId };
  const retry = { ...send, previewId: next.previewId, confirmation: api(next).confirmation };
  const failure = await api(retry, async () => {
    throw new Error(key);
  });
  assert.equal(failure.status, 'unknown');
  assert.throws(() => api(retry), /手続き済み/);
  assert.equal(getAiResult(project(), failure.resultId), undefined);
  assert.ok(!JSON.stringify(project()).includes(key));
});

function sendingFixture(t, request) {
  const { c, input, file } = fixture(t);
  const original = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-value';
  t.after(() => {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  });
  const url = new URL('http://local/api/ai-rules/instructions?taskId=TASK-a');
  const api = (body) =>
    handle({ c, url, method: body ? 'POST' : 'GET', body }, undefined, undefined, request);
  function prepare(allowedPaths, request = '変更') {
    const body = { ...input, request, policy: { ...input.policy, allowedPaths } };
    const { previewId } = api({ ...body, action: 'preview' });
    const draft = { ...body, previewId, targetPaths: ['note.txt'], action: 'providerPreview' };
    const { confirmation } = api(draft);
    return { ...draft, action: 'send', approved: true, confirmation };
  }
  return { api, prepare, file, c, project: () => readProjects(c).projects[0] };
}

test('未選択パスの削除・並べ替えでも通信中と受信後切断時に同一本文を再送しない', async (t) => {
  const received = [];
  const disconnect = Promise.withResolvers();
  const { api, prepare, c } = sendingFixture(t, async (_, init) => {
    received.push(init.body);
    return disconnect.promise;
  });
  const paths = ['note.txt', 'local.txt'];
  const first = prepare(paths);
  const reversed = prepare([...paths].reverse());
  const reduced = prepare(['note.txt']);
  assert.notEqual(first.confirmation, reversed.confirmation);
  assert.throws(() => api({ ...reversed, confirmation: first.confirmation }), /再確認/);
  const pending = api(first);
  const concurrent = Promise.allSettled([Promise.resolve().then(() => api(reversed))]);
  await Promise.resolve();
  disconnect.reject(new Error('connection closed'));
  assert.equal((await pending).status, 'unknown');
  assert.equal((await concurrent)[0].status, 'rejected');
  assert.throws(() => prepare(['note.txt']), /手続き済み/);
  assert.throws(() => api(reduced), /手続き済み/);
  updateProjects(c, (db) => {
    delete db.projects[0].aiResults[0].deliveryId;
  });
  assert.throws(() => api(reversed), /手続き済み/);
  assert.equal(received.length, 1);
});

test('余剰キーがあれば応答を保存せず、結果参照と取込を拒否', async (t) => {
  const { api, prepare, project } = sendingFixture(t, async () =>
    reply({
      patch: answer.patch + '@@ -4 +4 @@\n-a\n+b\n',
      blocks: [{ reason: '変更' }, { reason: '変更', command: 'unexpected' }],
    }),
  );
  const { resultId, status } = await api(prepare(['note.txt']));
  assert.equal(status, 'invalid');
  assert.ok(!('text' in project().aiResults[0]));
  assert.equal(api().results[0].text, undefined);
  assert.equal(getAiResult(project(), resultId), undefined);
  assert.deepEqual(listAiResults(project(), 'TASK-a'), []);
  assert.throws(() => assertAiResultCurrent(project(), resultId));
});

test('部分適用後も指示の照合だけは可能で規約・雛形・タスクの更新や削除は拒否', async (t) => {
  const { api, prepare, project, file } = sendingFixture(t, async () => reply());
  const { resultId } = await api(prepare(['note.txt']));
  assertAiResultCurrent(project(), resultId);
  writeFileSync(file, '部分適用');
  assert.throws(() => assertAiResultCurrent(project(), resultId));
  assertAiInstructionCurrent(project(), resultId);
  for (const change of [
    (p) => p.aiRules.rules.pop(),
    (p) => (p.aiRules.rules[0].text = '変更'),
    (p) => p.aiRules.templates.pop(),
    (p) => (p.aiRules.templates[0].text = '変更'),
    (p) => p.aiRules.instructions.pop(),
    (p) => p.aiRules.instructions[0].policy.maxLines++,
    (p) => (p.records[0].title = '変更'),
    (p) => p.tasks.pop(),
    (p) => (p.id = '別件'),
    (p) => (p.aiResults[0].status = 'invalid'),
  ]) {
    const copy = project();
    change(copy);
    assert.throws(() => assertAiInstructionCurrent(copy, resultId));
  }
});

test('送信時の依存先集合を照合し、順序・先行完了・承認進行は版に含めない', async (t) => {
  const { c, api, prepare, project } = sendingFixture(t, async () => reply());
  const planId = 'PLAN-a';
  const taskId = 'TASK-a';
  updateProjects(c, (db) => {
    const p = db.projects[0];
    p.plans = [{ id: planId, steps: [] }];
    Object.assign(p.tasks[0], { planId, status: 'pending' });
    for (const id of ['TASK-b', 'TASK-c', 'TASK-done'])
      p.tasks.push({ ...p.tasks[0], id, status: 'done' });
  });
  const update = (changes) =>
    tasks({
      c,
      method: 'POST',
      url: new URL('http://local/api/tasks'),
      body: { projectId: 'PROJECT-a', planId, taskId, action: 'update', ...changes },
    });
  update({ dependsOn: [] });
  const before = prepare(['note.txt']);
  update({ dependsOn: ['TASK-b', 'TASK-c'] });
  assert.throws(() => api(before), /再確認/);
  const send = prepare(['note.txt']);
  update({ dependsOn: ['TASK-c', 'TASK-b'] });
  const { resultId } = await api(send);
  const check = () => assertAiInstructionCurrent(project(), resultId);
  check();
  for (const dependsOn of [
    ['TASK-c'],
    ['TASK-c', 'TASK-done'],
    ['TASK-b', 'TASK-c', 'TASK-done'],
  ]) {
    update({ dependsOn });
    assert.throws(check);
  }
  update({ dependsOn: ['TASK-b', 'TASK-c'] });
  update({ taskId: 'TASK-c', status: 'pending' });
  check();
  update({ taskId: 'TASK-c', status: 'done' });
  updateProjects(c, (db) => {
    const p = db.projects[0];
    p.records[0] = Object.fromEntries(Object.entries(p.records[0]).reverse());
    p.records.push({ id: 'CHANGE-a', resultId, approvals: [{ blocks: ['first'] }] });
  });
  check();
  assertAiResultCurrent(project(), resultId);
});

test('旧指示版は依存なしでも履歴だけ保持し、取込と部分承認を拒否する', async (t) => {
  const { api, prepare, project } = sendingFixture(t, async () => reply());
  const { resultId } = await api(prepare(['note.txt']));
  const p = project();
  const { instructions, rules, templates } = p.aiRules;
  const row = p.aiResults[0];
  const current = row.instructionVersion;
  row.instructionVersion = digest(
    JSON.stringify([instructions[0], rules, templates[0], p.records[0]]),
  );
  assert.notEqual(current, row.instructionVersion);
  assert.equal(getAiResult(p, resultId).text, row.text);
  assert.throws(() => assertAiResultCurrent(p, resultId));
  assert.throws(() => assertAiInstructionCurrent(p, resultId));
  row.instructionVersion = current;
  for (const dependsOn of [undefined, null, 'TASK-b', [null], ['TASK-b', 'TASK-b']]) {
    p.tasks[0].dependsOn = dependsOn;
    assert.throws(() => assertAiInstructionCurrent(p, resultId));
  }
});

test('旧パスを含む手動・送信履歴と関連変更案を保護し、結果の取込を拒否して登録簿を維持', async (t) => {
  const { api, prepare, c, project } = sendingFixture(t, async () => reply());
  const { resultId } = await api(prepare(['note.txt']));
  const marker = 'sk-' + 'synthetic-legacy-12345';
  updateProjects(c, (db) => {
    const p = db.projects[0];
    const [sent] = p.aiRules.instructions;
    const oldBody = {
      ...structuredClone(sent),
      id: 'INSTRUCTION-body',
      ai: 'Codex',
      instruction: '依頼 ' + marker,
    };
    p.aiRules.instructions.push(oldBody);
    p.records.push({ id: 'CHANGE-body', instruction: oldBody });
    const manual = structuredClone(sent);
    manual.id = 'INSTRUCTION-old';
    manual.policy.allowedPaths.push(marker);
    manual.instruction += '\n許可 ' + JSON.stringify(manual.policy.allowedPaths);
    p.aiRules.instructions.push(manual);
    sent.policy.deniedPaths.push(marker);
    p.aiResults[0].instructionVersion = instructionVersion(p, sent);
    p.records.push({ id: 'CHANGE-old', instruction: manual });
    p.checklists = [
      { id: 'CHECKLIST-old', purpose: 'implementation', items: [{ id: 'ITEM-old' }] },
    ];
  });
  const file = join(c.dir, 'projects.json');
  const before = readFileSync(file);
  const { request, url } = await launch(t, c.root);
  const history = await (await request('/api/ai-rules/instructions?taskId=TASK-a')).json();
  assert.ok(!JSON.stringify(history).includes(marker));
  assert.equal(history.hiddenCount, 3);
  assert.deepEqual(history.instructions, []);
  assert.deepEqual(history.results, []);
  const related = await (await request('/api/related?projectId=PROJECT-a&id=CHANGE-old')).json();
  assert.equal(related.records[0].id, 'CHANGE-old');
  assert.ok(!JSON.stringify(related).includes(marker));
  const bodyRelated = await (
    await request('/api/related?projectId=PROJECT-a&id=CHANGE-body')
  ).json();
  assert.equal(bodyRelated.records[0].id, 'CHANGE-body');
  assert.ok(!JSON.stringify(bodyRelated).includes(marker));
  assert.equal(getAiResult(project(), resultId), undefined);
  assert.deepEqual(listAiResults(project(), 'TASK-a'), []);
  assert.throws(() => assertAiInstructionCurrent(project(), resultId));
  const instructionId = project().aiResults[0].instructionId;
  assert.throws(
    () =>
      api({
        projectId: 'PROJECT-a',
        taskId: 'TASK-a',
        action: 'check',
        id: instructionId,
        changes: [{ path: 'note.txt', added: 1, removed: 1 }],
      }),
    (e) => !e.message.includes(marker),
  );
  const proposed = await request('/api/implementation/propose', {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'PROJECT-a',
      taskId: 'TASK-a',
      resultId,
      instructionId,
      checklistId: 'CHECKLIST-old',
      itemId: 'ITEM-old',
    }),
  });
  assert.equal(proposed.status, 409);
  assert.ok(!(await proposed.text()).includes(marker));
  assert.ok(readFileSync(file).equals(before));
});

test('直接送信も判断できない記述の確認を必須とし、表示用の JSON では値を伏せる', async (t) => {
  const { c, input } = fixture(t);
  const original = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-value';
  t.after(() => {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  });
  const calls = [];
  const url = new URL('http://local/api/ai-rules/instructions');
  const api = (body) =>
    handle({ c, url, method: 'POST', body }, undefined, undefined, async (_, init) => {
      calls.push(init.body);
      return reply(answer);
    });
  const draft = { ...input, request: '見出しを直す\npassword foobarbaz' };
  const cautions = [{ place: '依頼文', line: 2, name: 'password' }];
  const first = api({ ...draft, action: 'preview' });
  assert.deepEqual(first.cautions, cautions);
  const prepare = { ...draft, previewId: first.previewId, targetPaths: ['note.txt'] };
  const shown = api({ ...prepare, action: 'providerPreview' });
  assert.deepEqual(shown.cautions, cautions);
  assert.doesNotMatch(JSON.stringify(shown), /foobarbaz/);
  const send = { ...prepare, action: 'send', approved: true, confirmation: shown.confirmation };
  assert.throws(() => api(send), /判断できない/);
  assert.equal(calls.length, 0);
  await api({ ...send, acknowledged: true });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /password foobarbaz/);
});
