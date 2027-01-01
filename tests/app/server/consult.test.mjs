import { caseHistory } from '../../helpers/traceability.mjs';
import test from 'node:test';
import { once } from 'node:events';
import { setImmediate as settle } from 'node:timers/promises';
import { server } from '../../../app/server/web.mjs';
import { mockCodex } from '../../helpers/codex.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync, linkSync } from 'node:fs';
import { join } from 'node:path';
import { catalog, sourceSwitches, settings } from '../../../app/services/review/tools.mjs';
import { handle } from '../../../app/server/ai-rules.mjs';
import { openRegistry, readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import { envelope, fixture, thinking } from '../../helpers/ai-provider.mjs';
import { attachSpec } from '../../helpers/chat-candidates.mjs';
import { git, setup as temporary } from '../../helpers/review.mjs';

function setupPlan(t, withHistory = false) {
  const { run, input, c, calls } = setup(t);
  let foreignId;
  updateProjects(c, (db) => {
    const p = db.projects[0],
      plan = { id: 'PLAN-a', title: '計画', specIds: ['SPEC-a'], steps: [] };
    p.plans = [plan];
    p.records.push(plan);
    Object.assign(p.tasks[0], { planId: plan.id, status: 'pending' });
    const design = {
      id: 'DESIGN-a',
      title: '設計',
      type: 'DESIGN',
      specIds: plan.specIds,
      content: '保存',
    };
    p.documents.push(design);
    p.records.push(design);
    // 試験履歴には承認待ちの変更案があり、次の作業の候補から外れる。
    if (withHistory) foreignId = caseHistory(p, design).run.id;
  });
  return { run, input, c, calls, foreignId };
}

test('次の作業・対応表・工程確認・候補生成・仕様変更の全32設定で相談の添付と送信を検査する', async (t) => {
  const { run, input, c, calls } = setupPlan(t);
  const next = 'suggest_next_task';
  const trace = 'check_traceability';
  const local = 'generate_test_cases';
  const gate = 'check_phase_gate';
  const spec = 'analyze_spec_change';
  updateProjects(c, (db) => {
    db.projects[0].specRevisions = {
      'SPEC-a': { id: 'SPEC-a', projectId: input.projectId, revision: 'rev', content: '旧版の条件' },
    };
  });
  const combinations = [next, trace, local, gate, spec].reduce(
    (sets, name) => [...sets, ...sets.map((off) => [...off, name])],
    [[]],
  );
  for (const disabled of combinations) {
    updateProjects(c, (db) => settings(db, { ...settings(db), disabled }));
    const { choices, selectionRevision, toolRevision } = await run(undefined, 'tracked');
    const draft = { ...input, toolRevision, selectionRevision, sourceIds: [] };
    assert.ok(!choices.some((row) => row.id === local));
    await assert.rejects(run({ ...draft, sourceIds: [local] }));
    for (const [name, id] of [[next, next + ':TASK-a'], [trace, trace], [gate, gate + ':PROJECT-a'], [spec, 'spec-change:SPEC-a']]) {
      assert.equal(choices.some((row) => row.id === id), !disabled.includes(name));
      if (disabled.includes(name)) await assert.rejects(run({ ...draft, sourceIds: [id] }));
      else draft.sourceIds.push(id);
    }
    const { confirmation } = await run(draft);
    await run({ ...draft, action: 'send', approved: true, confirmation });
    const { text } = calls.at(-1);
    assert.ok(!text.includes(local));
    assert.equal(text.includes('旧版の条件'), !disabled.includes(spec));
    assert.equal(text.includes('完了チェック（案件全体）'), !disabled.includes(gate));
    assert.equal(text.includes('先行タスクなし'), !disabled.includes(next));
    assert.equal(text.includes('対応表'), !disabled.includes(trace));
    assert.equal(text.includes('要件 1件'), !disabled.includes(trace));
  }
  assert.equal(calls.length, 32);
});

test('対応表は現在の計画について件数だけを明示添付し、許可変更後の送信を拒否', async (t) => {
  const { run, input, c, calls, foreignId } = setupPlan(t, true);
  const { toolRevision, selectionRevision, choices } = await run(undefined, 'tracked');
  const id = 'check_traceability';
  assert.ok(choices.some((r) => r.id === id));
  const draft = { ...input, toolRevision, selectionRevision, sourceIds: [id] };
  assert.doesNotMatch((await run(input)).materials, /対応表/);
  const preview = await run(draft);
  assert.match(preview.materials, /要件 1件/);
  assert.doesNotMatch(preview.materials, /SPEC-a|見出し|initial/);
  const send = { ...draft, action: 'send', approved: true, confirmation: preview.confirmation };
  await run(send);
  assert.equal(calls.length, 1);
  for (const text of [preview.materials, JSON.stringify(calls[0])]) {
    assert.ok(text.includes('テスト　部分1件'));
    assert.doesNotMatch(text, /foreign-only|PROJECT-other/);
    assert.ok(!text.includes(foreignId));
  }
  const next = await run(draft);
  updateProjects(c, (db) => settings(db, { ...settings(db), disabled: [id] }));
  await assert.rejects(run({ ...send, confirmation: next.confirmation }));
  await assert.rejects(run(draft));
  assert.equal(calls.length, 1);
  assert.ok(!(await run(undefined, 'tracked')).choices.some((r) => r.id === id));
});

test('対応表と候補生成の許可を独立させ、各変更で古い送信確認を拒否する', async (t) => {
  const { run, input, c, calls } = setup(t);
  const trace = 'check_traceability';
  const local = 'generate_test_cases';
  updateProjects(c, (db) => {
    const p = db.projects[0];
    const plan = { id: 'PLAN-a', title: '計画', specIds: ['SPEC-a'], steps: [] };
    p.plans = [plan];
    p.records.push(plan);
    p.tasks[0].planId = plan.id;
  });
  let stale;
  for (const disabled of [[], [local], [trace, local], [trace], []]) {
    updateProjects(c, (db) => settings(db, { ...settings(db), disabled }));
    if (stale) await assert.rejects(run(stale));
    const { choices, selectionRevision, toolRevision } = await run(undefined, 'tracked');
    const attach = !disabled.includes(trace);
    assert.equal(
      choices.some((item) => item.id === trace),
      attach,
    );
    assert.ok(!choices.some((item) => item.id === local));
    const draft = { ...input, selectionRevision, toolRevision, sourceIds: attach ? [trace] : [] };
    await assert.rejects(run({ ...draft, sourceIds: [local] }));
    if (!attach) await assert.rejects(run({ ...draft, sourceIds: [trace] }));
    const preview = await run(draft);
    assert.equal(preview.materials.includes('対応表'), attach);
    assert.doesNotMatch(preview.payload.text, /generate_test_cases|SPEC-a|見出し/);
    const send = { ...draft, action: 'send', approved: true, confirmation: preview.confirmation };
    await run(send);
    stale = { ...send, confirmation: (await run(draft)).confirmation };
  }
  assert.equal(calls.length, 5);
});

function setup(t) {
  const { c } = fixture(t);
  updateProjects(c, (db) => {
    const project = db.projects[0];
    delete project.impacts;
    delete project.aiRules;
    attachSpec(project);
  });
  const calls = [];
  const client = {
    ticket: () => 'synthetic',
    send: async (reserve) => {
      const { payload, validate } = reserve();
      calls.push(payload);
      return {
        result: { status: 'success', text: validate(JSON.stringify({ answer: '提案 <img>' })) },
      };
    },
  };
  const input = {
    projectId: 'PROJECT-a',
    taskId: 'TASK-a',
    ai: 'Codex',
    request: 'いま設定されているタスク読めている？',
    action: 'preview',
    sourceIds: ['TASK-a', 'SPEC-a'],
  };
  const run = async (body, query = 'consult') =>
    handle(
      {
        c,
        method: body ? 'POST' : 'GET',
        url: new URL('http://localhost/api/ai-rules/instructions?' + query),
        body,
      },
      undefined,
      undefined,
      undefined,
      client,
    );
  return { run, input, c, calls, client };
}

test('次の作業は明示選択時だけ送信し、設定変更・候補変更で古い確認を拒否', async (t) => {
  const { run, input, c, calls } = setup(t);
  updateProjects(c, (db) => {
    const p = db.projects[0];
    p.plans = [{ id: 'PLAN-a' }];
    Object.assign(p.tasks[0], { planId: 'PLAN-a', status: 'pending' });
  });
  const tracked = () => run(undefined, 'tracked');
  const choice = (await tracked()).choices.find((r) => r.kind === '次の作業');
  const body = { ...input, sourceIds: [choice.id] };
  const send = async (preview) =>
    run({ ...body, action: 'send', approved: true, confirmation: preview.confirmation });
  assert.doesNotMatch((await run(input)).payload.text, /先行タスクなし/);
  await send(await run(body));
  assert.match(calls[0].text, /次の作業\s編集\n未着手・先行タスクなし/);
  const before = await run(body);
  updateProjects(c, (db) => {
    db.projects[0].tasks[0].status = 'in_progress';
  });
  await assert.rejects(send(before));
  for (const key of ['suggest_next_task', 'get_task']) {
    const preview = await run(body);
    const stale = await run(body);
    updateProjects(c, (db) => settings(db, { ...settings(db), disabled: [key] }));
    assert.ok(!(await tracked()).choices.some((r) => r.kind === '次の作業'));
    await assert.rejects(run(body));
    await assert.rejects(send(preview));
    updateProjects(c, (db) => settings(db, { ...settings(db), disabled: [] }));
    await assert.rejects(send(stale));
  }
  assert.equal(calls.length, 1);
});

test('仕様変更は選択・確認時だけ模擬AIに送り、設定変更後に旧確認を拒否する', async (t) => {
  const { run, input, c, calls } = setup(t);
  updateProjects(c, (db) => {
    db.projects[0].specRevisions = {
      'SPEC-a': {
        id: 'SPEC-a',
        projectId: input.projectId,
        revision: 'rev',
        content: '旧版の条件',
      },
    };
  });
  const { choices, selectionRevision, toolRevision } = await run(undefined, 'tracked');
  const id = choices.find((r) => r.kind === '仕様変更').id;
  const body = { ...input, selectionRevision, toolRevision, sourceIds: [id] };
  const send = (confirmation) => run({ ...body, confirmation, approved: true, action: 'send' });
  assert.doesNotMatch((await run(input)).payload.text, /旧版の条件/);
  const preview = await run(body);
  assert.match(preview.payload.text, /旧版の条件/);
  assert.equal(calls.length, 0);
  await send(preview.confirmation);
  assert.deepEqual(calls, [preview.payload]);
  const stale = await run(body);
  updateProjects(c, (db) => {
    db.projects[0].specRevisions['SPEC-a'].revision = 'next';
  });
  await assert.rejects(send(stale.confirmation));
  const next = await run(body);
  updateProjects(c, (db) => settings(db, { ...settings(db), disabled: ['analyze_spec_change'] }));
  await assert.rejects(send(next.confirmation));
  await assert.rejects(run({ ...body, toolRevision: 1 }));
  assert.ok(!(await run(undefined, 'tracked')).choices.some((row) => row.id === id));
  updateProjects(c, (db) => settings(db, { ...settings(db), disabled: ['search_spec'] }));
  await assert.rejects(run({ ...body, toolRevision: 2 }));
  assert.equal(calls.length, 1);
});
test('改行だけの比較元と参照不可の修正タスクを相談に使わない', async (t) => {
  const { run, input, c, calls } = setup(t);
  updateProjects(c, (db) => {
    const p = db.projects[0];
    p.documents[0].content = '数量\n必須';
    p.specRevisions = {
      'SPEC-a': { id: 'SPEC-a', projectId: p.id, revision: 'rev', content: '数量\r\n必須' },
    };
    p.plans = [{ id: 'PLAN-a' }];
    Object.assign(p.tasks[0], { planId: 'PLAN-a', status: 'pending' });
    p.tasks[0].specChange = { targetId: 'DESIGN-z' };
    p.tasks[0].title = 'other-design';
  });
  assert.ok(!(await run(undefined, 'tracked')).choices.some((row) => row.kind === '仕様変更'));
  updateProjects(c, (db) => {
    db.projects[0].specRevisions['SPEC-a'].content = 'OrderQuantity';
    settings(db, { ...settings(db), disabled: ['search_design'] });
  });
  const { choices, toolRevision, selectionRevision } = await run(undefined, 'tracked');
  assert.doesNotMatch(JSON.stringify(choices), /仕様変更|other-design|DESIGN-z/);
  for (const id of ['spec-change:SPEC-a', input.taskId, 'suggest_next_task:' + input.taskId])
    await assert.rejects(run({ ...input, toolRevision, selectionRevision, sourceIds: [id] }));
  assert.equal(calls.length, 0);
});

test('相談は確認したタスク・関連仕様だけを送信し、変更用の指示と結果を発行しない', async (t) => {
  const { run, input, c, calls } = setup(t);
  const before = readProjects(c);
  const preview = await run(input);
  assert.match(preview.payload.text, /見出しを短くする/);
  assert.doesNotMatch(preview.payload.text, /原本を送信|短くする.*規約|initial/);
  const send = { ...input, action: 'send', confirmation: preview.confirmation, approved: true };
  await assert.rejects(run({ ...send, approved: false }));
  await assert.rejects(run({ ...send, chatStage: 'generate' }));
  await assert.rejects(run(send, 'chat'));
  await assert.rejects(run(send, 'consult&chat'));
  assert.equal(calls.length, 0);
  assert.deepEqual(await run(send), {
    status: 'answered',
    answer: '提案 <img>',
    traceId: preview.traceId,
    delivery: 'received',
  });
  assert.deepEqual(calls, [preview.payload]);
  await assert.rejects(run(send), /使用済み/);
  assert.deepEqual(readProjects(c), before);
});

test('参照・質問・タスク変更と秘密情報を拒否する', async (t) => {
  const { run, input, c, calls } = setup(t);
  const send = async () => ({
    ...input,
    action: 'send',
    approved: true,
    confirmation: (await run(input)).confirmation,
  });
  await assert.rejects(run({ ...(await send()), request: '別の質問' }));
  await assert.rejects(run({ ...(await send()), taskId: 'TASK-b' }));
  const pending = await send();
  updateProjects(c, (db) => {
    db.projects[0].documents[0].content += '改訂';
  });
  await assert.rejects(run(pending));
  await assert.rejects(run({ ...input, request: 'password=private' }));
  updateProjects(c, (db) => {
    db.projects[0].documents[0].content = 'token=private';
  });
  await assert.rejects(run(input));
  assert.equal(calls.length, 0);
});

test('一覧と確認は選択案件の通常の追跡ファイルに限定してリンクや未追跡・秘密を除外する', async (t) => {
  const { run, input, c, calls } = setup(t);
  const root = c.root;
  const outside = join(root, '..', 'outside-' + root.split(/[\\/]/).at(-1));
  mkdirSync(outside);
  t.after(async () =>
    (await import('node:fs/promises')).rm(outside, { recursive: true, force: true }),
  );
  writeFileSync(join(outside, 'other.txt'), 'outside');
  linkSync(join(outside, 'other.txt'), join(root, 'hard.txt'));
  git(root, 'add', 'hard.txt');
  git(
    root,
    'update-index',
    '--add',
    '--cacheinfo',
    '100644',
    git(root, 'rev-parse', ':note.txt').trim(),
    'linked/other.txt',
  );
  symlinkSync(outside, join(root, 'linked'), 'junction');
  writeFileSync(join(root, 'untracked.txt'), 'untracked');
  const listing = await run(undefined, 'tracked');
  assert.ok(listing.paths.includes('note.txt'));
  for (const path of [
    '../outside',
    '.env',
    'untracked.txt',
    'hard.txt',
    'linked/other.txt',
    join(outside, 'other.txt'),
  ]) {
    assert.ok(!listing.paths.includes(path));
    await assert.rejects(run({ ...input, targetPaths: [path] }));
  }
  for (const path of ['config.txt', 'binary.txt'])
    await assert.rejects(run({ ...input, targetPaths: [path] }));
  const draft = { ...input, targetPaths: ['note.txt'] };
  const preview = await run(draft);
  assert.match(preview.payload.text, /initial/);
  writeFileSync(join(root, 'note.txt'), 'changed');
  await assert.rejects(
    run({ ...draft, action: 'send', approved: true, confirmation: preview.confirmation }),
  );
  assert.equal(calls.length, 0);
});

test('合成SQLiteと実HTTPで送信の証跡を確認し、応答後の不一致・例外で本文や内部情報を返さない', async (t) => {
  const { project: p } = fixture(t);
  const c = openRegistry(null, temporary(t).aux);
  updateProjects(c, (db) => {
    const plan = { id: 'PLAN-a', title: '計画', steps: [] };
    p.plans = [plan];
    p.tasks[0].planId = plan.id;
    p.links.push({ fromId: plan.id, toId: 'TASK-a', relation: 'hasTask' });
    p.records.push(plan);
    attachSpec(p);
    db.projects.push(p, {
      id: 'PROJECT-b',
      directory: c.dir,
      name: '別件',
      records: [],
      links: [],
    });
    db.activeProjectId = p.id;
  });
  const events = [];
  t.mock.method(console, 'info', (prefix, line) => {
    assert.equal(prefix, 'consult');
    events.push(JSON.parse(line));
  });
  const options = { raw: '非表示の回答' };
  const { client, calls } = mockCodex(options);
  await client.settings('login');
  await settle();
  assert.equal((await client.settings()).state, 'ready');
  let after,
    interrupted = false;
  const connection = {
    get ready() {
      return client.ready;
    },
    ticket: client.ticket,
    async send(...args) {
      if (interrupted) {
        args[0]();
        throw new Error('internal-only');
      }
      const result = await client.send(...args);
      after?.();
      return result;
    },
  };
  let url;
  t.mock.method(console, 'log', (line) => {
    url = new URL(line.slice(11));
  });
  const srv = server(
    c,
    0,
    new Map([['ai-rules', (args) => handle(args, undefined, undefined, undefined, connection)]]),
  );
  t.after(() => srv.close());
  await once(srv, 'listening');
  const count = () => calls.filter((c) => c.method === 'turn/start').length;
  const post = async (body, status) => {
    const response = await fetch(url.origin + '/api/ai-rules/instructions?consult', {
      method: 'POST',
      headers: {
        Origin: url.origin,
        Authorization: 'Bearer ' + url.hash.slice(1),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status);
    return response.json();
  };
  const input = {
    projectId: p.id,
    taskId: 'TASK-a',
    ai: 'Codex',
    request: '非表示の質問',
    sourceIds: ['RULE-a'],
  };
  const confirmations = [];
  async function preview() {
    const { confirmation } = await post({ ...input, action: 'preview' }, 200);
    confirmations.push(confirmation);
    return { ...input, action: 'send', confirmation, approved: true };
  }
  const failed = async (body, reason, delivery = 'none', status = 409) => {
    const response = await post(body, status);
    assert.equal(response.consultation.reason, reason);
    assert.equal(response.consultation.delivery, delivery);
    assert.deepEqual(response.consultation, events.at(-1));
    assert.doesNotMatch(
      JSON.stringify(response),
      /非表示の質問|非表示の回答|internal-only|短くする|private-login/,
    );
    assert.ok(!JSON.stringify(response).includes(body.confirmation));
  };
  const mismatch = await preview();
  await failed({ ...mismatch, sourceIds: [] }, 'mismatch');
  await failed(mismatch, 'used');
  const expired = await preview();
  const future = Date.now() + 610000;
  const clock = t.mock.method(Date, 'now', () => future);
  await failed(expired, 'expired');
  clock.mock.restore();
  assert.equal(count(), 0);
  options.before = () =>
    updateProjects(c, (db) => {
      db.projects[0].aiRules.rules[0].text = '改訂';
    });
  await failed(await preview(), 'mismatch');
  assert.equal(count(), 0);
  delete options.before;
  interrupted = true;
  await failed(await preview(), 'unexpected', 'unknown', 500);
  interrupted = false;
  assert.equal(count(), 0);
  after = () =>
    updateProjects(c, (db) => {
      db.activeProjectId = 'PROJECT-b';
    });
  await failed(await preview(), 'changed', 'received');
  assert.equal(count(), 1);
  const text = calls.find((c) => c.method === 'turn/start').params.input[0].text;
  assert.match(text, /規約\u3000規約\n改訂/);
  assert.doesNotMatch(text, /編集|仕様|見出し|note.txt|PROJECT|TASK/);
  updateProjects(c, (db) => {
    db.activeProjectId = p.id;
  });
  after = () => {
    throw new Error('internal-only');
  };
  await failed(await preview(), 'unexpected', 'sent', 500);
  assert.equal(count(), 2);
  after = undefined;
  options.raw = '';
  const empty = await post(await preview(), 200);
  assert.equal(empty.delivery, 'sent');
  assert.equal(empty.failure, 'empty');
  assert.equal(count(), 3);
  options.disconnect = true;
  await failed(await preview(), 'changed', 'sent');
  assert.equal(count(), 4);
  for (const event of events) {
    assert.deepEqual(Object.keys(event).sort(), ['delivery', 'reason', 'stage', 'time', 'traceId']);
    assert.ok(Number.isFinite(Date.parse(event.time)));
    assert.match(event.traceId, /^[0-9a-f-]{36}$/);
  }
  const log = JSON.stringify(events);
  assert.doesNotMatch(log, /非表示|internal-only|短くする|改訂|private-login/);
  assert.ok(confirmations.every((id) => !log.includes(id)));
});

test('全オフなら入力だけ、個別オンでも選択した本文だけ。旧確認と別案件を拒否', async (t) => {
  const { run, input, c, calls } = setup(t);
  const all = [...catalog, ...sourceSwitches].map((s) => s.name);
  updateProjects(c, (db) => {
    const p = db.projects[0];
    const design = { id: 'DESIGN-a', title: '設計', type: 'DESIGN', content: '設計だけ' };
    p.documents.push(design);
    p.records.push(design);
    p.aiRules = { rules: [{ id: 'RULE-a', title: '規約', text: '規約だけ' }] };
    p.tasks[0].description = 'タスクだけ';
  });
  const set = (allowed) =>
    updateProjects(c, (db) =>
      settings(db, { ...settings(db), disabled: all.filter((n) => n !== allowed) }),
    );
  const draft = { ...input, request: '入力だけ', sourceIds: [] };
  const send = async (body, preview) =>
    run({ ...body, action: 'send', approved: true, confirmation: preview.confirmation });
  const sources = [
    ['get_task', 'TASK-a', 'タスクだけ'],
    ['search_spec', 'SPEC-a', '見出しを短くする'],
    ['search_design', 'DESIGN-a', '設計だけ'],
    ['get_rules', 'RULE-a', '規約だけ'],
    ['get_files', null, 'initial'],
  ];
  set(null);
  const listing = await run(undefined, 'tracked');
  assert.deepEqual(listing.choices, []);
  assert.deepEqual(listing.paths, []);
  await send(draft, await run(draft));
  assert.ok(calls[0].text.endsWith(draft.request));
  const fixed = calls[0].text;
  for (const [key, id, content] of sources) {
    const selected = id ? { ...draft, sourceIds: [id] } : { ...draft, targetPaths: ['note.txt'] };
    await assert.rejects(run(selected), /Tool設定/);
    set(key);
    const preview = await run(selected);
    assert.ok(preview.materials.includes(content));
    await send(selected, preview);
    assert.equal(calls.at(-1).text, fixed + '\n\n' + preview.materials);
    await send(draft, await run(draft));
    assert.equal(calls.at(-1).text, fixed);
    const pending = await run(selected);
    set(null);
    await assert.rejects(send(selected, pending));
  }
  set('get_task');
  const stale = await run(draft);
  updateProjects(c, (db) => {
    db.activeProjectId = 'PROJECT-b';
  });
  await assert.rejects(send(draft, stale));
  assert.equal(calls.length, 11);
});

test('工程の添付は明示選択時の集計だけ。状態変更とオフで旧確認を拒否する', async (t) => {
  const { run, input, c, calls } = setup(t);
  const draft = { ...input, sourceIds: ['check_phase_gate:PROJECT-a'] };
  const preview = await run(draft);
  assert.match(preview.materials, /工程.*案件全体/);
  assert.doesNotMatch(preview.materials, /TASK-|SPEC-|編集/);
  const send = { ...draft, action: 'send', approved: true, confirmation: preview.confirmation };
  updateProjects(c, (db) => {
    db.projects[0].documents = [];
  });
  await assert.rejects(run(send));
  const again = await run(draft);
  updateProjects(c, (db) => {
    db.projects[0].toolSettings = { revision: 1, disabled: ['check_phase_gate'], tests: [] };
  });
  await assert.rejects(run({ ...send, confirmation: again.confirmation }), /オフ/);
  await assert.rejects(run(draft), /オフ/);
  await assert.rejects(run({ ...draft, sourceIds: ['check_phase_gate:PROJECT-b'] }));
  assert.equal(calls.length, 0);
});

test('Claude へのセキュリティ相談は思考付きの回答を表示し、拒否・制限の理由を区別する', async (t) => {
  const { c } = fixture(t);
  updateProjects(c, (db) => {
    const project = db.projects[0];
    attachSpec(project);
    project.documents[0].content = 'ログイン失敗時はパスワードの正誤を表示しない';
  });
  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-consult-only';
  t.after(() => {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  });
  t.mock.method(console, 'info', () => {});
  const calls = [];
  let respond;
  const url = new URL('http://localhost/api/ai-rules/instructions?consult');
  const run = async (body) =>
    handle({ c, method: 'POST', url, body }, undefined, undefined, async (_, options) => {
      calls.push(JSON.parse(options.body));
      return respond();
    });
  const input = {
    projectId: 'PROJECT-a',
    taskId: 'TASK-a',
    ai: 'Claude',
    request: 'ログイン画面の認証とパスワード検証の脆弱性を直したい。token の期限も確認して',
    sourceIds: ['SPEC-a'],
  };
  const send = async () => {
    const { confirmation } = await run({ ...input, action: 'preview' });
    return run({ ...input, action: 'send', approved: true, confirmation });
  };
  const text = '認証の失敗回数を制限し、トークンの期限を検証します。error の詳細は表示しません。';
  respond = () => envelope([thinking, { type: 'text', text }]);
  const answered = await send();
  assert.equal(answered.status, 'answered');
  assert.equal(answered.answer, text);
  assert.match(calls[0].system, /利用者がこのツールに登録した開発案件.*安全の保証は不要/);
  for (const [make, status, failure, delivery] of [
    [() => envelope([], 'refusal'), 'invalid', 'refused', 'sent'],
    [() => envelope([], 'max_tokens'), 'invalid', 'truncated', 'sent'],
    [() => new Response('', { status: 429 }), 'failed', 'rate', 'sent'],
    [() => new Response('', { status: 503 }), 'unknown', 'server', 'unknown'],
  ]) {
    respond = make;
    const { traceId, ...result } = await send();
    assert.ok(traceId);
    assert.deepEqual(result, { status, failure, delivery });
  }
  const count = calls.length;
  for (const request of ['パスワードは hunter2 です', 'token=private'])
    await assert.rejects(run({ ...input, request, action: 'preview' }), /値を伏せ字に.*追跡ID/);
  assert.equal(calls.length, count);
});

test('相談は機密の値を質問・資料・ファイルのどこからも送らず、判断できない値は確認した場合だけ送る', async (t) => {
  const { run, input, c, calls } = setup(t);
  const logs = [];
  t.mock.method(console, 'info', (...args) => logs.push(args.join(' ')));
  const put = (text, file = '本文') => {
    updateProjects(c, (db) => {
      db.projects[0].tasks[0].description = text;
    });
    writeFileSync(join(c.root, 'note.txt'), file);
    git(c.root, 'add', 'note.txt');
  };
  const draft = (request, extra = {}) => ({ ...input, request, sourceIds: [], ...extra });
  for (const text of [
    'Password for admin: hunter2x9',
    'パスワード\nhunter2x9',
    'password: |\n  hunter2x9',
    'Server=db;Password=MySecretPassword;User=app',
    'DB_PASSWORD=Secure@2024',
    'user,password\nadmin,hunter2x9',
  ]) {
    put('説明');
    await assert.rejects(run(draft(text)), /伏せ字/);
    put(text);
    await assert.rejects(run(draft('質問', { sourceIds: ['TASK-a'] })), /伏せ字/);
    put('説明', text);
    await assert.rejects(run(draft('質問', { targetPaths: ['note.txt'] })));
  }
  assert.equal(calls.length, 0);

  put('説明\npassword foobarbaz');
  const doubtful = draft('パスワード abcdefgh', { sourceIds: ['TASK-a'] });
  const send = async (more) => {
    const preview = await run(doubtful);
    assert.deepEqual(preview.cautions, [
      { place: '質問', line: 1, name: 'パスワード' },
      { place: 'タスク　編集', line: 2, name: 'password' },
    ]);
    return run({
      ...doubtful,
      action: 'send',
      approved: true,
      confirmation: preview.confirmation,
      ...more,
    });
  };
  for (const more of [{}, { acknowledged: false }, { acknowledged: 'true' }])
    await assert.rejects(send(more), /今回は未送信.*判断できない/);
  assert.equal(calls.length, 0);
  await send({ acknowledged: true });
  assert.equal(calls.length, 1);
  assert.doesNotMatch(logs.join('\n'), /abcdefgh|foobarbaz/);

  // 以前は通過していた形。質問・資料・ファイルのどこにあっても、確認なしでは送らない。
  const mixed = 'Kx7v' + 'Q2mZ';
  for (const text of [
    'パスワード（本番）: 12345678',
    'Password for admin: correcthorse',
    'Password = MySecretPassword;',
    '<key>api_key</key>\n<string>' + mixed + '</string>',
    '// token for CI\nconst t = "' + mixed + '";',
    '- value: ' + mixed + '\n  name: DB_PASSWORD',
    // 数字・大小の混在・記号を含む値は、場所や表、単語と年の形でも確認に回す。
    'パスワードを DhipbJBJyHDu' + 'vVIx/SHqZaUl に変えました',
    "await page.fill('#password', 'VdRpXxOCTKeN" + "HsV/rjZRSUqP');",
    'パスワードは下表のとおりです。\n\n| 環境 | 利用者 | 値 |\n|---|---|---|\n| 開発 | dev | 別途 |\n| 検証 | stg | 別途 |\n| 本番 | admin | Summer2024 |',
    'パスワードを 4821-3377-9910 に変えました',
    // 語の隣の行、文の途中、3桁区切りの数字、末尾が == の鍵も確認に回す。
    '管理者パスワードの件です。\n検証環境では Kx7v/' + 'Q2mZ を使ってください。',
    '1. tanaka / Summer' + '73! を入力\n2. パスワード誤りと出る',
    'パスワードを 482-133-907 に変えました',
    'API_KEY の値\nnFq8ZkVtXw3L' + 'rPaYbHcD2g==',
    "CREATE USER app IDENTIFIED WITH caching_sha2_password BY 'release-2024';",
  ]) {
    put(text, text);
    for (const target of [
      draft(text),
      draft('質問', { sourceIds: ['TASK-a'] }),
      draft('質問', { targetPaths: ['note.txt'] }),
    ]) {
      const shown = await run(target).catch((error) => error);
      if (shown instanceof Error) continue;
      assert.ok(shown.cautions?.length, text);
      const { confirmation } = shown;
      await assert.rejects(
        run({ ...target, action: 'send', approved: true, confirmation }),
        /今回は未送信.*判断できない/,
      );
    }
  }
  assert.equal(calls.length, 1);

  // 21件目以降も件数を示す。
  const many = Array.from({ length: 25 }, (_, i) => 'password kxvqm' + String.fromCharCode(97 + i));
  const listed = await run(draft(many.join('\n')));
  assert.equal(listed.cautions.length, 20);
  assert.equal(listed.moreCautions, 5);

  // 疑わしい値がなければ、確認の手数は増えない。
  put('説明');
  const plain = await run(draft('パスワード検証の抜けを直したい'));
  assert.ok(!('cautions' in plain));
});

test('確認後に資料の本文・題名、選択した規約、接続が変わったら相談を送信しない', async (t) => {
  const { c, input, calls, run, client } = setup(t);
  updateProjects(c, (db) => {
    const project = db.projects[0];
    const rule = { id: 'RULE-consult', title: '規約', text: '短く書く' };
    project.aiRules = { rules: [rule], templates: [], instructions: [] };
    project.records.push(rule);
  });
  const body = { ...input, sourceIds: ['SPEC-a', 'RULE-consult'] };
  const edit = (change) => () => updateProjects(c, (db) => change(db.projects[0]));
  const changes = [
    edit((p) => (p.documents[0].content += '改訂')),
    edit((p) => (p.documents[0].title += '改題')),
    edit((p) => (p.aiRules.rules[0].text += '改訂')),
    () => (client.ticket = () => 'other'),
  ];
  for (const change of changes) {
    const { confirmation } = await run(body);
    change();
    await assert.rejects(
      run({ ...body, action: 'send', approved: true, confirmation }),
      /今回は未送信です/,
    );
  }
  assert.equal(calls.length, 0);
  const { confirmation } = await run(body);
  await run({ ...body, action: 'send', approved: true, confirmation });
  assert.equal(calls.length, 1);
});

test('Codex へログインし直したら、確認を取り直しても前の接続の同意では相談を送信しない', async (t) => {
  const { c, input } = setup(t);
  const logs = [];
  t.mock.method(console, 'info', (...args) => logs.push(args.join(' ')));
  const options = { raw: '回答' };
  const { client, calls } = mockCodex(options);
  const login = async () => {
    await client.settings('login');
    await settle();
    return (await client.settings()).codexVersion;
  };
  const run = async (body) =>
    handle(
      {
        c,
        method: 'POST',
        url: new URL('http://localhost/api/ai-rules/instructions?consult'),
        body: { ...input, sourceIds: [], request: 'password foobarbaz', ...body },
      },
      undefined,
      undefined,
      undefined,
      client,
    );
  const send = (codexVersion, confirmation) =>
    run({ codexVersion, confirmation, action: 'send', approved: true, acknowledged: true });
  const sent = () => calls.filter((call) => call.method === 'turn/start').length;
  const versions = [await login()];
  for (const email of ['private@example.invalid', 'other@example.invalid']) {
    const old = versions.at(-1);
    const { confirmation, cautions } = await run({ codexVersion: old, action: 'preview' });
    assert.equal(cautions.length, 1);
    await client.settings('logout');
    options.email = email;
    versions.push(await login());
    await assert.rejects(send(old, confirmation), /今回は未送信です/);
    for (const codexVersion of [old, undefined, null])
      await assert.rejects(run({ codexVersion, action: 'preview' }), /今回は未送信です/);
    const fresh = await run({ codexVersion: versions.at(-1), action: 'preview' });
    await assert.rejects(send(old, fresh.confirmation), /今回は未送信です/);
    assert.equal(sent(), 0);
  }
  // 状態を取得し直しただけなら、そのまま送信できる。
  const current = versions.at(-1);
  const { confirmation } = await run({ codexVersion: current, action: 'preview' });
  await client.settings();
  assert.equal((await send(current, confirmation)).status, 'answered');
  assert.equal(sent(), 1);
  const kept = logs.join('\n') + JSON.stringify(readProjects(c)) + JSON.stringify(calls);
  for (const version of versions) assert.ok(!kept.includes(version));
});
