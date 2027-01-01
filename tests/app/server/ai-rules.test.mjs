import test from 'node:test';
import { launch } from '../../helpers/review.mjs';
import assert from 'node:assert/strict';
import { fixture } from '../../helpers/ai-provider.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import { handle } from '../../../app/server/ai-rules.mjs';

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

test('タスク一覧は所属する計画を返し、計画を決められないタスクでは省く', () => {
  const { api, project, input } = setup();
  const planOf = () => api().tasks.find((task) => task.id === input.taskId).planId;
  // 共通索引だけにあるタスクは、別のタスクの計画で補わない。
  project.tasks = [{ id: 'TASK-other', dependsOn: [], planId: 'PLAN-b' }];
  assert.equal(planOf(), undefined);
  project.tasks.push({ id: input.taskId, dependsOn: [], planId: 'PLAN-a' });
  assert.equal(planOf(), 'PLAN-a');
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
  async (t) => {
    const { c, input } = fixture(t);
    const { request, url } = await launch(t, c.root);
    async function post(path, body, size, expected) {
      const json = JSON.stringify({ projectId: input.projectId, ...body });
      const padded = json + ' '.repeat(size - Buffer.byteLength(json));
      assert.equal(Buffer.byteLength(padded), size);
      const response = await request('/api/ai-rules' + path, {
        method: 'POST',
        headers: { Origin: url.origin, 'Content-Type': 'application/json' },
        body: padded,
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
