import test from 'node:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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

function setup() {
  const project = {
    id: 'P',
    records: [
      { id: 'TASK-a', title: '保存', specIds: ['SPEC-a'] },
      { id: 'TASK-b', title: '別件', specIds: [] },
    ],
    links: [],
  };
  const db = { activeProjectId: 'P', projects: [project] };
  const storage = { readProjects: () => structuredClone(db), updateProjects: (_, fn) => fn(db) };
  let serial = 0;
  const trace = {
    createId: (prefix) => prefix + '-' + ++serial,
    upsertRecord: (p, r) => {
      p.records = p.records.filter((x) => x.id !== r.id).concat(r);
    },
    removeRecord: (p, id) => {
      p.records = p.records.filter((x) => x.id !== id);
    },
    linkRecords: (p, link) => p.links.push(link),
  };
  function api(body, path = '') {
    return handle(
      {
        method: body ? 'POST' : 'GET',
        url: new URL('http://local/api/ai-rules' + path),
        body: body && { projectId: 'P', ...body },
      },
      storage,
      trace,
    );
  }
  const rule = api({ action: 'create', kind: 'RULE', title: '規約', text: '日本語' });
  const template = api({ action: 'create', kind: 'TEMPLATE', title: '雛形', text: '小さく変更' });
  const input = {
    taskId: 'TASK-a',
    ai: 'Claude',
    ruleIds: [rule.id],
    templateId: template.id,
    request: '空欄を拒否',
    policy: { allowedPaths: ['src/'], deniedPaths: [], maxLines: 1, maxFiles: 1 },
  };
  const instruct = (body) => api({ action: 'preview', ...input, ...body }, '/instructions');
  return { api, rule, template, instruct, project, input };
}

test('日本語1800文字を再送なしで記録し、記録用JSONの上限超過はプレビュー前に拒否', () => {
  const { api, input } = setup();
  const path = '/instructions';
  const preview = { ...input, projectId: 'P', action: 'preview', request: 'あ'.repeat(1800) };
  function post(body) {
    const json = JSON.stringify(body);
    assert.ok(Buffer.byteLength(json) <= 1048576);
    return api(JSON.parse(json), path);
  }
  const { previewId, instruction } = post(preview);
  const record = { ...preview, action: 'record', previewId };
  assert.ok(
    Buffer.byteLength(JSON.stringify({ ...preview, action: 'record', instruction })) > 4096,
  );
  for (const change of [
    { previewId: 'bad' },
    { projectId: 'other' },
    { ai: 'Codex' },
    { request: '別の依頼' },
    { taskId: 'TASK-b' },
  ]) {
    assert.throws(() => post({ ...record, ...change }), /再確認/);
  }
  post(record);
  const history = api(null, path + '?taskId=TASK-a').instructions;
  assert.equal(history.length, 1);
  assert.equal(history[0].instruction, instruction);
  const request = preview.request + '.'.repeat(1048576 - Buffer.byteLength(JSON.stringify(record)));
  const boundary = post({ ...preview, request });
  assert.equal(
    post({ ...record, request, previewId: boundary.previewId }).instruction,
    boundary.instruction,
  );
  assert.throws(() => post({ ...preview, request: request + 'x' }), /記録できる長さ/);
});

test('CRUD、プレビュー後の更新、実指示の再読込とタスク分離', () => {
  const { api, rule, template, instruct, project } = setup();
  const history = (id) => api(null, '/instructions?taskId=TASK-' + id).instructions;
  const { instruction, previewId } = instruct();
  assert.match(instruction, /小さく変更.*空欄を拒否.*日本語.*src\//s);
  assert.deepEqual(history('a'), []);
  const saved = instruct({ action: 'record', previewId });
  assert.deepEqual(saved.specIds, ['SPEC-a']);
  assert.equal(project.links.length, 3);
  assert.equal(saved.ai, 'Claude');
  assert.deepEqual(
    instruct({ action: 'check', id: saved.id, changes: [{ path: 'src/a', added: 0, removed: 1 }] }),
    { files: 1, lines: 1 },
  );
  assert.throws(() => instruct({ action: 'check', id: saved.id, taskId: 'TASK-b' }), /一致/);
  for (const [kind, item] of [
    ['RULE', rule],
    ['TEMPLATE', template],
  ]) {
    assert.equal(api({ ...item, kind, action: 'update', text: '変更済み' }).id, item.id);
    assert.throws(() => instruct({ action: 'record', previewId }), /再確認/);
  }
  const next = instruct({ ai: 'Codex' });
  instruct({ previewId: next.previewId, ai: 'Codex', action: 'record' });
  api({ action: 'delete', kind: 'RULE', id: rule.id });
  api({ action: 'delete', kind: 'TEMPLATE', id: template.id });
  assert.deepEqual(api().rules, []);
  assert.deepEqual(api().templates, []);
  assert.deepEqual(history('b'), []);
  assert.deepEqual(
    history('a').map((x) => x.instruction),
    [instruction, next.instruction],
  );
  assert.throws(() => instruct());
});

test('不正な入力、対象切替、存在しないIDを拒否', () => {
  const { api, instruct, rule } = setup();
  assert.equal(handle({ method: 'GET', url: new URL('http://local/api/other') }), undefined);
  for (const invalid of [
    { projectId: 'other' },
    { taskId: 'x' },
    { ai: 'other' },
    { templateId: rule.id },
    { ruleIds: [] },
    { ruleIds: [rule.id, rule.id] },
    { request: ' ' },
    { action: 'record', instruction: '差替え' },
    { policy: null },
  ])
    assert.throws(() => instruct(invalid));
  for (const invalid of [
    { title: '' },
    { text: 12 },
    { kind: 'OTHER' },
    { action: 'bad' },
    { action: 'delete', id: 'unknown' },
  ])
    assert.throws(() => api({ ...rule, kind: 'RULE', action: 'create', ...invalid }));
  assert.equal(api().rules.length, 1);
});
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
  assert.throws(() => api({ ...send, approved: false }));
  assert.throws(() => api({ ...send, confirmation: 'stale' }));
  assert.throws(() => api({ ...send, projectId: 'PROJECT-b' }));
  assert.throws(() => api({ ...send, ai: 'Codex' }));
  const mutate = (fn) => updateProjects(c, (db) => fn(db.projects[0]));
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

test('許可・禁止パスの秘密値はプレビューも手動記録も拒否し、通常の除外名は維持', () => {
  for (const ai of ['Codex', 'Claude']) {
    const { input, instruct, project } = setup();
    const policy = {
      ...input.policy,
      deniedPaths: ['.env', 'src/secrets/', 'credentials.json', 'token.txt', 'private.key'],
    };
    const { previewId } = instruct({ ai, policy });
    for (const field of ['deniedPaths', 'allowedPaths']) {
      const secret = 'sk-' + 'synthetic-key-12345678';
      const unsafe = { ...policy, [field]: [secret] };
      for (const params of [
        { action: 'preview' },
        { action: 'record' },
        { action: 'record', previewId },
      ]) {
        assert.throws(
          () => instruct({ ai, policy: unsafe, ...params }),
          (e) => /秘密/.test(e.message) && !e.message.includes(secret),
        );
      }
      assert.equal(project.aiRules.instructions.length, 0);
    }
    const saved = instruct({ ai, policy, action: 'record', previewId });
    assert.deepEqual(saved.policy, policy);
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
  if (existsSync(new URL('../../../app/services/review/ai-result.mjs', import.meta.url))) {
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
  }
  assert.ok(readFileSync(file).equals(before));
});

test('案件既定、タスク指定、手動を区別し、解除後は継承しない', () => {
  const { api, project, input, rule } = setup();
  const other = api({ action: 'create', kind: 'RULE', title: '別規約', text: '別の本文' });
  project.tasks = [{ id: input.taskId, dependsOn: [] }, { id: 'TASK-b' }];
  project.defaults = { ruleIds: [rule.id] };
  const auto = { ...input, action: 'preview' };
  delete auto.ruleIds;
  const post = (args = {}) => api({ ...auto, ...args }, '/instructions');
  const set = (args = {}) => api({ action: 'setTaskRules', taskId: input.taskId, ...args });
  const { previewId, instruction } = post();
  assert.match(instruction, /日本語/);
  assert.equal(api().tasks[0].ruleSource, 'project');
  set({ ruleIds: [other.id] });
  assert.throws(() => post({ action: 'record', previewId }), /再確認/);
  assert.equal(api().tasks[0].ruleSource, 'task');
  assert.match(post().instruction, /別の本文/);
  assert.match(post({ ruleIds: [rule.id] }).instruction, /日本語/);
  assert.throws(() => post({ ruleIds: [] }), /規約/);
  for (const ruleIds of [[rule.id, rule.id], ['foreign'], null])
    assert.throws(() => set({ ruleIds }));
  assert.throws(() => set({ projectId: 'other' }));
  assert.throws(() => set({ taskId: 'TASK-missing' }));
  set({ ruleIds: [] });
  assert.throws(() => post(), /規約/);
  assert.deepEqual(api().tasks[0].ruleIds, []);
  assert.equal(api().tasks[1].ruleSource, 'project');
  set();
  assert.deepEqual(project.tasks, [{ id: input.taskId, dependsOn: [] }, { id: 'TASK-b' }]);
  const saved = post({ action: 'record', previewId: post().previewId });
  assert.deepEqual(saved.ruleIds, [rule.id]);
  assert.equal(saved.instruction, instruction);
  project.defaults.ruleIds = [];
  assert.throws(() => post(), /規約/);
  delete project.defaults.ruleIds;
  assert.equal(api().tasks[0].ruleSource, 'none');
});

test(
  '共通配信で作成と指示は1 MiB、更新は発行ID分を許容、初期値と検査は4096バイト',
  { skip: !existsSync(new URL('../../../app/server/attachments.mjs', import.meta.url)) },
  async (t) => {
    const { c, input } = fixture(t);
    const { request, url } = await launch(t, c.root);
    async function post(path, body, size, expected) {
      const json = JSON.stringify({ projectId: input.projectId, ...body });
      const response = await request('/api/ai-rules' + path, {
        method: 'POST',
        headers: { Origin: url.origin, 'Content-Type': 'application/json' },
        body: json + ' '.repeat(size - Buffer.byteLength(json)),
      });
      assert.equal(response.status, expected);
      return response.json();
    }
    for (const kind of ['RULE', 'TEMPLATE']) {
      const body = { projectId: input.projectId, kind, action: 'create', title: '長文', text: '' };
      const bytes = 1048576 - Buffer.byteLength(JSON.stringify(body));
      body.text = '文'.repeat(Math.floor(bytes / 3)) + '.'.repeat(bytes % 3);
      const saved = await post('', body, 1048576, 200);
      assert.equal(saved.text, body.text);
      await post('', { ...body, text: body.text + 'x' }, 1048577, 413);
      const update = {
        ...body,
        id: saved.id,
        action: 'update',
        text: body.text.replace('文', '改'),
      };
      const limit = 1048576 + (kind === 'RULE' ? 49 : 53);
      assert.equal(Buffer.byteLength(JSON.stringify(update)), limit);
      assert.equal((await post('', update, limit, 200)).text, update.text);
      await post('', { ...update, text: update.text + 'x' }, limit + 1, 413);
      const data = await (await request('/api/ai-rules')).json();
      assert.equal(
        (kind === 'RULE' ? data.rules : data.templates).find((row) => row.id === saved.id).text,
        update.text,
      );
    }
    const path = '/instructions';
    const draft = { ...input, request: 'あ'.repeat(1800), action: 'preview' };
    const { previewId, instruction } = await post(path, draft, 1048576, 200);
    const record = { ...draft, previewId, action: 'record' };
    const stored = await post(path, record, 1048576, 200);
    assert.equal(stored.instruction, instruction);
    const prepare = {
      ...draft,
      previewId,
      action: 'providerPreview',
      targetPaths: ['note.txt'],
      chatStage: 'generate',
      comparisonId: 'example',
      candidateId: 'example',
    };
    const { payload } = await post(path, prepare, 1048576, 200);
    assert.ok(payload.messages[0].content.includes(draft.request));
    const unapproved = { ...prepare, action: 'send', approved: false };
    await post(path, unapproved, 1048576, 409);
    for (const body of [draft, record, prepare, unapproved]) await post(path, body, 1048577, 413);
    for (const [endpoint, body] of [
      [
        path,
        {
          action: 'check',
          taskId: input.taskId,
          id: stored.id,
          changes: [{ path: 'note.txt', added: 1, removed: 0 }],
        },
      ],
      ['', { taskId: input.taskId, action: 'setTaskRules', ruleIds: input.ruleIds }],
    ]) {
      await post(endpoint, body, 4096, 200);
      await post(endpoint, body, 4097, 413);
    }
  },
);

test('規約を旧本文に戻しても改訂前の確認は使えない', () => {
  const { api, instruct, rule } = setup();
  const { previewId } = instruct();
  for (const text of ['改訂', rule.text]) api({ ...rule, kind: 'RULE', action: 'update', text });
  assert.throws(() => instruct({ action: 'record', previewId }), /再確認/);
});

test('保存済みの長文を切り捨てずにプレビューし、直接送信だけ上限で止める', (t) => {
  const { c, input } = fixture(t);
  const text = '長文の規約'.repeat(10000);
  updateProjects(c, (db) => {
    db.projects[0].aiRules.rules[0].text = text;
  });
  const api = (body) =>
    handle({
      c,
      url: new URL('http://local/api/ai-rules/instructions'),
      method: 'POST',
      body: { ...input, ...body },
    });
  const { previewId, instruction } = api({ action: 'preview' });
  assert.ok(instruction.includes(text));
  assert.throws(
    () => api({ action: 'providerPreview', previewId, targetPaths: ['note.txt'] }),
    /128 KiB/,
  );
  assert.equal(readProjects(c).projects[0].aiRules.instructions.length, 0);
});
