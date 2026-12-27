import test from 'node:test';
import assert from 'node:assert/strict';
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
  return { api, rule, template, instruct, project };
}

test('CRUD、プレビュー後の更新、実指示の再読込とタスク分離', () => {
  const { api, rule, template, instruct, project } = setup();
  const history = (id) => api(null, '/instructions?taskId=TASK-' + id).instructions;
  const { instruction } = instruct();
  assert.match(instruction, /小さく変更.*空欄を拒否.*日本語.*src\//s);
  assert.deepEqual(history('a'), []);
  const saved = instruct({ action: 'record', instruction });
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
    assert.throws(() => instruct({ action: 'record', instruction }), /再確認/);
  }
  const next = instruct({ ai: 'Codex' });
  instruct({ ...next, ai: 'Codex', action: 'record' });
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
