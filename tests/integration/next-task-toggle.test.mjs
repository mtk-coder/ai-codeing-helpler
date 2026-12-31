import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { server } from '../../app/server/web.mjs';
import { openRegistry, readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { fixture, reply } from '../helpers/ai-provider.mjs';
import { answer, attachSpec, clear } from '../helpers/chat-candidates.mjs';
import { git, patch, setup } from '../helpers/review.mjs';

const next = 'suggest_next_task';
const suggestion = next + ':TASK-a';
const settings = 'implementation/tools';
const from =
  'export function double(x) {\n if (x === 3) return 6;' +
  '\n'.repeat(15) +
  'return x + 2;\n}\n';
const to = from.replace('=== 3', '=== 0').replace('x + 2', 'x * 2');

// 合成 Git・SQLite・模擬 AI と実 HTTP で、照合から差分生成まで終えた案を用意する。
async function prepare(t, legacyOff = false) {
  const { aux: home } = setup(t);
  const { project, input, file } = fixture(t, from);
  const { projectId, taskId } = input;
  const { directory } = project;
  attachSpec(project);
  const plan = { id: 'PLAN-a', title: '計画', steps: [], specIds: ['SPEC-a'] };
  project.plans = [plan];
  project.records.push(plan);
  project.links.push({ fromId: plan.id, toId: taskId, relation: 'hasTask' });
  Object.assign(project.tasks[0], { planId: plan.id, status: 'pending' });
  project.records[0].planId = plan.id;
  project.checklists = [
    { id: 'CL-a', purpose: 'implementation', items: [{ id: 'IT-a', text: '表示' }] },
  ];
  project.toolSettings = {
    revision: 1,
    disabled: legacyOff ? [next] : [],
    tests: [{ taskId, path: 'note.txt', exportName: 'double', input: 3, expected: 6 }],
  };
  const c = openRegistry(null, home);
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
    db.projects.push(project);
  });

  const key = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-only';
  t.after(() => {
    if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = key;
  });
  const http = fetch;
  const calls = [];
  const replies = [
    clear,
    answer(readFileSync(patch(setup(t).aux, directory, from, to), 'utf8'), ['条件', '計算']),
  ];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    calls.push(body);
    return reply(replies[calls.length - 1] ?? '回答');
  });
  let url;
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) url = new URL(line.slice(11));
  });
  const srv = server(c, 0);
  t.after(() => srv.close());
  await once(srv, 'listening');
  const api = async (path, body, status = 200) => {
    const response = await http(new URL('/api/' + path, url), {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + url.hash.slice(1),
        Origin: url.origin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  const save = async (change) => {
    const { selectionRevision, revision, disabled, tests } = await api(settings);
    const body = { projectId, selectionRevision, revision, disabled, tests, ...change };
    return api(settings, body);
  };
  const send = async (choice, beforeSend, status) => {
    const draft = {
      ...input,
      ...choice,
      chatStage: choice?.comparisonId ? 'generate' : 'compare',
      targetPaths: ['note.txt'],
    };
    const chat = 'ai-rules/instructions?chat';
    const { previewId } = await api(chat, { ...draft, action: 'preview' });
    const { confirmation } = await api(chat, { ...draft, action: 'providerPreview', previewId });
    await beforeSend?.();
    const body = { ...draft, action: 'send', previewId, confirmation, approved: true };
    return api(chat, body, status);
  };
  const { comparisonId } = await send();
  const { resultId, checksPassed } = await send({ comparisonId, candidateId: 'C1' });
  assert.equal(checksPassed, true);
  const args = { projectId, taskId, resultId };
  const read = () => readProjects(c).projects[0];
  return {
    api,
    save,
    send,
    calls,
    read,
    file,
    edit: (fn) => updateProjects(c, (db) => fn(db.projects[0], db)),
    evidence: () => structuredClone([read().toolSettings, read().aiResults]),
    state: () => [
      git(directory, 'rev-parse', 'HEAD'),
      git(directory, 'show', ':note.txt'),
      readFileSync(file, 'utf8'),
    ],
    propose: () =>
      api('implementation/propose', {
        ...args,
        instructionId: read().aiResults.at(-1).instructionId,
        checklistId: 'CL-a',
        itemId: 'IT-a',
      }),
    apply: async (change, index, status = 200) => {
      const { gitRoot, selectionRevision } = await api('implementation');
      const body = {
        projectId,
        taskId,
        gitRoot,
        selectionRevision,
        changeId: change.id,
        digest: change.digest,
        blockIds: [change.blocks[index].id],
        approved: true,
      };
      return api('implementation/apply', body, status);
    },
    call: (name, status) => api(settings + '/call', { name, arguments: args }, status),
    consult: (body, status) =>
      api(
        'ai-rules/instructions?consult',
        { projectId, taskId, ai: 'Claude', request: '質問', action: 'preview', ...body },
        status,
      ),
    tracked: () => api('ai-rules/instructions?tracked'),
  };
}

// 修正前は切替だけで検査設定の版が進み、取込と承認が 409 になった。
for (const [title, before, between] of [
  ['取込前から OFF のまま', [[next]], []],
  ['取込前の OFF→ON', [[next], []], []],
  ['部分承認後に OFF のまま', [], [[next]]],
  ['部分承認後の OFF→ON', [], [[next], []]],
])
  test(title + 'でも再照合せず既存案と検査結果を反映できる', async (t) => {
    const { api, save, calls, read, evidence, state, propose, apply, call } = await prepare(t);
    const toggle = async (disabled) => {
      const held = [evidence(), state()];
      const old = await api(settings);
      const saved = await save({ disabled });
      assert.deepEqual(saved.disabled, disabled);
      assert.ok(saved.revision > old.revision);
      // 古い設定画面からの上書きは引き続き拒否する。
      const { projectId, selectionRevision, revision } = old;
      await api(settings, { projectId, selectionRevision, revision, disabled: [] }, 409);
      assert.deepEqual([evidence(), state()], held);
      // 反映後は対象の版が進むので、候補への Tool 呼出は取込前だけ成功する。
      if (!read().records.some((r) => r.approvals?.length))
        assert.equal((await call('run_tests')).status, 'passed');
      const { next: shown } = (await api('implementation?dashboard')).dashboard;
      assert.equal(shown?.disabled === true, disabled.includes(next));
    };
    for (const disabled of before) await toggle(disabled);
    const partial = await apply(await propose(), 1);
    assert.equal(partial.approvals[0].testReceipt.status, 'passed');
    assert.equal(state()[2], from.replace('x + 2', 'x * 2'));
    for (const disabled of between) await toggle(disabled);
    const done = await apply(partial, 0);
    assert.equal(done.status, 'applied');
    assert.deepEqual(state().slice(1), [to, to]);
    assert.equal(read().aiResults.length, 2);
    assert.equal(calls.length, 2);
  });

test('#120 の形式で検査設定に残った OFF も、以後の切替で既存案を失効させない', async (t) => {
  const { save, read, evidence, propose, apply, call, api } = await prepare(t, true);
  assert.deepEqual((await api(settings)).disabled, [next]);
  await call(next, 409);
  const held = evidence();
  assert.deepEqual((await save({ disabled: [] })).disabled, []);
  assert.equal((await call(next)).status, 'passed');
  assert.deepEqual(evidence(), held);
  const partial = await apply(await propose(), 1);
  assert.deepEqual((await save({ disabled: [next] })).disabled, [next]);
  await call(next, 409);
  assert.equal((await apply(partial, 0)).status, 'applied');
  // 必須検査の変更で検査設定を書き直しても、提案の選択は保つ。
  assert.deepEqual((await save({ disabled: ['check_rules', next] })).disabled.sort(), [
    'check_rules',
    next,
  ]);
  assert.deepEqual(read().toolSettings.disabled, ['check_rules']);
});

test('#120 の OFF 記録は必須検査だけの変更でも OFF を保つ', async (t) => {
  const { save, call } = await prepare(t, true);
  assert.deepEqual((await save({ disabled: [next, 'check_rules'] })).disabled.sort(), [
    'check_rules',
    next,
  ]);
  assert.deepEqual((await save({ disabled: [next] })).disabled, [next]);
  await call(next, 409);
});

test('提案の OFF は利用と添付を拒否し、切替前の送信確認は再 ON 後も使えない', async (t) => {
  const { save, calls, call, consult, tracked } = await prepare(t);
  const draft = async () => {
    const { toolRevision, selectionRevision, choices } = await tracked();
    return {
      shown: choices.some((row) => row.id === suggestion),
      body: { toolRevision, selectionRevision, sourceIds: [suggestion] },
    };
  };
  const confirm = async (body) => {
    const { confirmation } = await consult(body);
    return { ...body, action: 'send', approved: true, confirmation };
  };
  const initial = await draft();
  assert.equal(initial.shown, true);
  const beforeOff = await confirm(initial.body);
  const beforeOn = await confirm(initial.body);
  const question = await confirm({ ...initial.body, sourceIds: [] });
  assert.equal((await call(next)).status, 'passed');
  await save({ disabled: [next] });
  const off = await draft();
  assert.equal(off.shown, false);
  await call(next, 409);
  await consult(initial.body, 409);
  await consult(off.body, 409);
  await consult(beforeOff, 409);
  await consult(question, 409);
  await save({ disabled: [] });
  await consult(beforeOn, 409);
  assert.equal(calls.length, 2);
  const again = await draft();
  assert.equal(again.shown, true);
  await consult(await confirm(again.body));
  assert.equal(calls.length, 3);
  assert.match(calls[2], /先行タスクなし/);
});

test('実装依頼の確認後に接続が変われば、提案の切替と重なっても送信しない', async (t) => {
  const { save, send, calls } = await prepare(t);
  const reconnect = async () => {
    await save({ disabled: [next] });
    process.env.ANTHROPIC_API_KEY = 'synthetic-other';
  };
  await send({ request: '別の変更' }, reconnect, 409);
  assert.equal(calls.length, 2);
});

test('必須検査・定義・対象・根拠の変更は、提案の切替と重なっても失効させる', async (t) => {
  const { save, read, edit, evidence, state, file, propose, apply } = await prepare(t);
  const partial = await apply(await propose(), 1);
  const [saved, held] = [read(), state()];
  const tests = structuredClone(saved.toolSettings.tests);
  for (const [name, change] of [
    ['必須検査の OFF', () => save({ disabled: ['check_rules'] })],
    ['提案と必須検査の同時 OFF', () => save({ disabled: [next, 'check_rules'] })],
    [
      '必須検査の OFF→ON',
      async () => {
        await save({ disabled: [next, 'check_rules'] });
        await save({ disabled: [] });
      },
    ],
    // 他の任意 Tool の既存の扱いは変えない。
    ['工程確認の OFF', () => save({ disabled: ['check_phase_gate'] })],
    ['試験定義', () => save({ disabled: [next], tests: [{ ...tests[0], expected: 7 }] })],
    ['仕様', () => edit((p) => (p.documents[0].content += '\n変更'))],
    ['規約', () => edit((p) => (p.aiRules.rules[0].text = '長くする'))],
    ['検査結果', () => edit((p) => (p.aiResults.at(-1).toolReport.passed = false))],
  ]) {
    await change();
    await save({ disabled: [...new Set([...(await save({})).disabled, next])] });
    await apply(partial, 0, 409);
    assert.deepEqual(state(), held, name);
    edit((_, db) => (db.projects[0] = structuredClone(saved)));
  }
  await save({ disabled: [next] });
  const kept = evidence();
  writeFileSync(file, held[2] + '// 別の編集\n');
  await apply(partial, 0, 409);
  assert.equal(readFileSync(file, 'utf8'), held[2] + '// 別の編集\n');
  writeFileSync(file, held[2]);
  assert.deepEqual(evidence(), kept);
  // 同じ状態に戻せば反映できるので、上の拒否は各変更によるもの。
  assert.equal((await apply(partial, 0)).status, 'applied');
});

test('作業案件を往復した後は、提案を切り替えても旧世代の案を反映しない', async (t) => {
  const { save, edit, read, state, propose, apply } = await prepare(t);
  const partial = await apply(await propose(), 1);
  const held = state();
  const { id } = read();
  for (const active of [null, id]) edit((_, db) => (db.activeProjectId = active));
  for (const disabled of [[next], []]) {
    await save({ disabled });
    await apply(partial, 0, 409);
    assert.deepEqual(state(), held);
  }
});
