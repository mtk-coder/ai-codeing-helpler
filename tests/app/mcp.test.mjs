import test from 'node:test';
import { catalog } from '../../app/services/review/tools.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { fixture, reply, answer as patch } from '../helpers/ai-provider.mjs';
import { attachSpec, answer, clear } from '../helpers/chat-candidates.mjs';
import { openRegistry, readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { server } from '../../app/server/web.mjs';
import { caseHistory, reviewWriter, reviewSequence } from '../helpers/traceability.mjs';
import { git, setup } from '../helpers/review.mjs';

const implementation = '+export function diff(x: number, y: number): number { return x - y; }';
for (const [language, replacement, target = 'note.txt', noDesign = false] of [
  ...(process.env.ACH_TEST_PYTHON_IMAGE ? [['docker', '+class Price: pass', 'price.py']] : []),
  ['typescript', implementation, 'math.ts'],
  ['typescript', implementation, 'math.ts', true],
  ['typescript', implementation, 'math.d.ts'],
  ['javascript', '+export function updated(x) { return x * 2; }'],
  ['typescript', '+export function updated(x: number, y: number): number { return x - y; }'],
  ['python', '+def updated(x, y):\n+    return x - y'],
]) test(language + ' ' + target + (noDesign ? ' 設計オフ' : '') + ' SQLite、実 HTTP、MCP stdio で照合から検査・無効化・権限分離まで確認する', async (t) => {
  const { aux: home } = setup(t);
  const declaration = target === 'math.d.ts';
  const original = declaration ? 'export declare function diff(x: number, y: number): number;'
    : target === 'math.ts' ? implementation.slice(1).replace('x - y','x + y') : 'initial';
  const { project, input, file } = fixture(t, original + '\n', target);
  const c = openRegistry(null, home);
  const { taskId, projectId } = input;
  attachSpec(project);
  project.specRevisions = {'SPEC-a': {projectId, id:'SPEC-a', revision:'rev', content:'変更前の見出し'}};
  const plan = { id: 'PLAN-a', title: '計画', steps: [], specIds: ['SPEC-a'] };
  const design = {
    id: 'DESIGN-a',
    title: '設計',
    type: 'DESIGN',
    specIds: ['SPEC-a'],
    content: '先頭行を更新',
  };
  if (noDesign) {
    project.specRevisions['SPEC-a'].content = 'OrderQuantity';
    Object.assign(design, { title: 'other-design', specIds: [], content: 'OrderQuantity' });
  }
  project.documents.push(design);
  project.plans = [plan];
  project.records.push(plan, design);
  project.tasks[0].status = 'pending';
  if (target === 'math.ts') {
    const step = { id: 'STEP-a', title: '確認', dependsOn: [] };
    plan.steps.push(step);
    project.records.push({ ...step, specIds: plan.specIds });
    project.links.push({ fromId: plan.id, toId: step.id, relation: 'contains' });
  }
  project.tasks[0].planId = project.records[0].planId = plan.id;
  project.links.push({ fromId: plan.id, toId: taskId, relation: 'hasTask' });
  project.checklists = [
    { id: 'CL-a', purpose: 'implementation', items: [{ id: 'IT-a', text: '表示' }] },
  ];
  const foreignId = language === 'javascript' ? caseHistory(project, design).run.id : undefined;
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
    db.projects.push(project);
  });
  const previous = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-only';
  t.after(() => {
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous;
  });
  let url;
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) url = new URL(line.slice(11));
  });
  const srv = server(c, 0);
  t.after(() => srv.close());
  await once(srv, 'listening');
  const compare = structuredClone(clear);
  for (const candidate of compare.candidates)
    candidate.evidenceIds = noDesign ? ['E1','E2','E3'] : ['E1', 'E2', 'E3', 'E4'];
  for (const candidate of compare.candidates) candidate.targets[0].path = target;
  const generation = answer(
    patch.patch.replaceAll('note.txt',target).replace('-initial','-'+original).replace('+updated',replacement).replace('@@ -1 +1 @@',language==='python'?'@@ -1 +1,2 @@':'@@ -1 +1 @@'),
    ['変更'],
  );
  generation.blocks[0].path = target;
  generation.blocks[0].evidenceIds = [...compare.candidates[0].evidenceIds];
  if (!noDesign) generation.blocks[0].checks.push({ ok: true, difference: '一致', fix: '不要' });
  const http = fetch;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    if (calls === 2) {
      calls++;
      return reply(patch);
    }
    if (noDesign) assert.doesNotMatch(options.body, /other-design|DESIGN-a|OrderQuantity/);
    else assert.match(options.body, /先頭行を更新/);
    assert.doesNotMatch(options.body, /updated/);
    return reply(++calls === 1 ? compare : generation);
  });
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
    assert.equal(response.status, status, JSON.stringify(data.error));
    return data;
  };
  const settings = 'implementation/tools',
    chat = 'ai-rules/instructions?chat';
  const config = await api(settings);
  delete config.tools;
  delete config.sourceSwitches;
  const parameters = language==='javascript'?{input:3}:{language,args:[9,3]};
  const tests = [{ taskId, path: target, exportName: target === 'note.txt' ? 'updated' : 'diff', ...parameters, expected: 6 }];
  await api(settings,{...config,tests:[{...tests[0],input:3,args:[3]}]},409);
  const before = () => [git(project.directory,'rev-parse','HEAD'), git(project.directory,'write-tree'),
    readFileSync(file,'utf8'), readProjects(c).projects[0].records.filter((r)=>r.id.startsWith('CHANGE-'))];
  const initial = before();
  if (declaration) {
    const refused = await api(settings,{...config,tests},409);
    assert.match(refused.error,/宣言ファイル/);
    assert.deepEqual((await api(settings)).tests,[]);
    // 以前の版で保存済みだった許可を再現する。新規登録の拒否だけでは不十分。
    updateProjects(c, (db) => { db.projects[0].toolSettings = {revision:1,disabled:[],tests}; });
  }
  const permission=language==='docker'?{confirmRunner:true,runner:{
    runtime:'docker',image:process.env.ACH_TEST_PYTHON_IMAGE,detection:config.detection.revision,
    language:'Python',version:'3.11',manager:'pip',cwd:'.',files:[],build:[],analysis:[],
    test:['python3','price.py'],approved:true,timeout:15
  }}:{tests};
  const ready = declaration ? await api(settings) : await api(settings, { ...config, ...permission, disabled: noDesign ? ['search_design'] : [] });
  delete ready.tools;
  delete ready.sourceSwitches;
  await api(settings, { ...config, disabled: ['get_task'] }, 409);
  const send = async (choice) => {
    const draft = {
      ...input,
      ...choice,
      chatStage: choice ? 'generate' : 'compare',
      targetPaths: [target],
    };
    const { previewId } = await api(chat, { ...draft, action: 'preview' });
    const { confirmation } = await api(chat, { ...draft, action: 'providerPreview', previewId });
    return api(chat, { ...draft, action: 'send', previewId, confirmation, approved: true });
  };
  const { comparisonId } = await send();
  assert.ok(comparisonId);
  const { resultId, checksPassed } = await send({ comparisonId, candidateId: 'C1' });
  assert.equal(calls, 2);
  assert.equal(checksPassed, !declaration);
  const args = { projectId, taskId, resultId };
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL('../../app/mcp.mjs', import.meta.url)), projectId, taskId, resultId],
    { env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  t.after(() => child.kill());
  const reader = createInterface({ input: child.stdout });
  const invoke = async (method, params) => {
    // Windows の並行試験では Git と子プロセスの起動待ちも含む。隔離サーバーと同じ上限にする。
    const next = once(reader, 'line', { signal: AbortSignal.timeout(15000) });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n');
    return JSON.parse((await next)[0]).result;
  };
  assert.ok((await invoke('initialize', { protocolVersion: '2025-06-18' })).capabilities.tools);
  const { tools } = await invoke('tools/list');
  assert.deepEqual(tools.map((tool) => tool.name), catalog.map((tool) => tool.name));
  assert.ok(tools.some(t => t.name === 'suggest_next_task'));
  assert.equal(tools.length, 16);
  assert.ok(tools.some(t => t.name === 'analyze_spec_change'));
  const specCall = { name:'analyze_spec_change', arguments:args };
  if (noDesign) {
    const result = await invoke('tools/call', specCall);
    const response = await api(settings + '/call', specCall, 409);
    assert.equal(result.isError, true);
    assert.doesNotMatch(JSON.stringify([result,response]), /other-design|DESIGN-a|OrderQuantity/);
    const row = readProjects(c).projects[0].aiResults.at(-1);
    const proposed = await api('implementation/propose', {...args,instructionId:row.instructionId,checklistId:'CL-a',itemId:'IT-a'});
    assert.doesNotMatch(JSON.stringify(proposed), /other-design|DESIGN-a|OrderQuantity/);
    return;
  }
  if (declaration) {
    const call = {name:'run_tests',arguments:args};
    const result = (await invoke('tools/call',call)).structuredContent;
    assert.equal(result.status,'skipped');
    assert.match(result.details[0],/未実施.*宣言ファイル/);
    assert.deepEqual(await api(settings+'/call',call),result);
    const row = readProjects(c).projects[0].aiResults.at(-1);
    assert.equal(row.toolReport.passed,false);
    await api('implementation/propose',{...args,instructionId:row.instructionId,checklistId:'CL-a',itemId:'IT-a'},409);
    assert.deepEqual(before(),initial);
    return;
  }
  for (const tool of tools) {
    const params = { name: tool.name, arguments: args };
    const result = await invoke('tools/call', params);
    const expectedStatus = { check_phase_gate: 'skipped', check_traceability: 'failed' };
    if (foreignId) expectedStatus.suggest_next_task = 'skipped';
    assert.equal(result.structuredContent?.status, expectedStatus[tool.name] ?? 'passed', tool.name);
    if (tool.name === 'suggest_next_task')
      assert.deepEqual(result.structuredContent.details,
        foreignId ? ['対象タスクは候補外です。'] : [taskId, '未着手・先行タスクなし']);
    if (tool.name === 'analyze_spec_change')
      assert.match(result.structuredContent.details.join(' '), /変更前の見出し.*設計 確定/);
    assert.deepEqual(result.structuredContent, await api(settings + '/call', params));
    if (foreignId && tool.name === 'check_traceability') {
      assert.ok(result.structuredContent.details.includes('テスト　部分1件'));
      assert.ok(!JSON.stringify(result).includes(foreignId));
      assert.doesNotMatch(JSON.stringify(result), /foreign-only|PROJECT-other/);
    }
    assert.doesNotMatch(
      JSON.stringify(result),
      /synthetic-only|原本を送信しない|blocked.txt|diff --git/,
    );
  }
  for (const params of [
    { name: 'apply', arguments: args },
    { name: 'generate_test_cases', arguments: args },
    ...['projectId', 'taskId', 'resultId', 'command'].map((k) => ({
      name: 'get_task',
      arguments: { ...args, [k]: 'other' },
    })),
  ]) {
    assert.equal((await invoke('tools/call', params)).isError, true);
    await api(settings + '/call', params, 409);
  }
  const row = readProjects(c).projects[0].aiResults.at(-1);
  const proposal = {
    ...args,
    instructionId: row.instructionId,
    checklistId: 'CL-a',
    itemId: 'IT-a',
  };
  if (target === 'math.ts') {
    const trace = { name: 'check_traceability', arguments: args };
    const write = await reviewWriter(api, projectId);
    await reviewSequence(write, plan, taskId, async (state) => {
      const result = (await invoke('tools/call', trace)).structuredContent;
      assert.deepEqual(result, await api(settings + '/call', trace));
      assert.ok(result.details.includes('レビュー　' + state + '1件'));
      assert.doesNotMatch(JSON.stringify(result), /注文条件|STEP-a|PLAN-a/);
    });
  }
  const change = await api('implementation/propose', proposal);
  const view = await api('implementation');
  const apply = {
    projectId,
    taskId,
    changeId: change.id,
    digest: change.digest,
    gitRoot: view.gitRoot,
    selectionRevision: view.selectionRevision,
    blockIds: [change.blocks[0].id],
    approved: true,
  };
  await api('implementation/apply', { ...apply, approved: false }, 409);
  if(language==='docker'){
    const applied=await api('implementation/apply',apply);
    assert.equal(applied.approvals[0].testReceipt.status,'passed');
    assert.equal(git(project.directory,'show',':price.py'),'class Price: pass\n');
    return;
  }
  if (target === 'math.ts') {
    const off = await api(settings, {...ready,disabled:['analyze_spec_change']});
    assert.equal((await invoke('tools/call', specCall)).isError, true);
    await api(settings + '/call', specCall, 409);
    const restored=await api(settings, {...off,disabled:[]});
    const trace = {name:'check_traceability', arguments:args};
    const local = 'generate_test_cases';
    let config = restored;
    for (const disabled of [[trace.name], [trace.name, local], [trace.name, local, specCall.name], [local], []]) {
      const previous = config;
      config = await api(settings, { ...previous, disabled });
      delete config.tools;
      delete config.sourceSwitches;
      assert.deepEqual(new Set(config.disabled), new Set(disabled));
      assert.ok(config.revision > previous.revision);
      await api(settings, previous, 409);
      const result = await invoke('tools/call', trace);
      if (disabled.includes(trace.name)) {
        assert.equal(result.isError, true);
        await api(settings + '/call', trace, 409);
      } else {
        assert.deepEqual(result.structuredContent, await api(settings + '/call', trace));
      }
      const task = await invoke('tools/call', { name: 'get_task', arguments: args });
      assert.equal(task.structuredContent.status, 'passed');
    }
    const applied = await api('implementation/apply',apply);
    assert.equal(applied.approvals[0].testReceipt.status,'passed');
    assert.equal(readFileSync(file,'utf8'),implementation.slice(1)+'\n');
    assert.equal(git(project.directory,'show',':math.ts'),implementation.slice(1)+'\n');
    const cells=async()=> (await api('traceability?projectId='+projectId)).rows[0].cells;
    assert.equal((await cells()).implementation.state,'反映済み');
    assert.equal((await cells()).test.state,'合格');
    writeFileSync(file,'changed\n');
    assert.equal((await cells()).test.state,'古い結果');
    return;
  }
  const scope = { name: 'check_scope', arguments: args };
  writeFileSync(file, 'index only\n');
  git(project.directory, 'add', '--', 'note.txt');
  writeFileSync(file, 'initial\n');
  assert.equal((await invoke('tools/call', scope)).isError, true);
  await api(settings + '/call', scope, 409);
  await api('implementation/apply', apply, 409);
  assert.equal(git(project.directory, 'show', ':note.txt'), 'index only\n');
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
  const saved = (id) => readProjects(c).projects[0].records.find((r) => r.id === id);
  assert.deepEqual(saved(change.id).approvals, []);
  git(project.directory, 'add', '--', 'note.txt');
  const disabled = await api(settings, { ...ready, disabled: ['check_rules'] });
  delete disabled.tools;
  delete disabled.sourceSwitches;
  const params = { name: 'check_rules', arguments: args };
  assert.equal((await invoke('tools/call', params)).isError, true);
  await api(settings + '/call', params, 409);
  await api('implementation/apply', apply, 409);
  await api(settings, { ...disabled, disabled: [] });
  await api('implementation/apply', apply, 409);
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
  assert.equal(calls, 2);

  // 旧 HTTP で得た直接応答は、本人承認があっても必須の照合・試験を代替できない。
  const legacy = 'ai-rules/instructions';
  const draft = { ...input, targetPaths: ['note.txt'] };
  const { previewId } = await api(legacy, { ...draft, action: 'preview' });
  const { confirmation } = await api(legacy, { ...draft, action: 'providerPreview', previewId });
  const direct = await api(legacy, {
    ...draft,
    action: 'send',
    previewId,
    confirmation,
    approved: true,
  });
  const stored = readProjects(c).projects[0].aiResults.at(-1);
  assert.equal(stored.toolReport, undefined);
  const legacyChange = await api('implementation/propose', {
    ...proposal,
    resultId: direct.resultId,
    instructionId: stored.instructionId,
  });
  assert.match(legacyChange.blockedReason, /必須検査/);
  await api(
    'implementation/propose',
    {
      projectId,
      taskId,
      checklistId: 'CL-a',
      instructionId: stored.instructionId,
      patch: patch.patch,
      annotations: [{ itemId: 'IT-a', reason: '変更' }],
    },
    409,
  );
  const refusal = await api(
    'implementation/apply',
    {
      ...apply,
      changeId: legacyChange.id,
      digest: legacyChange.digest,
      blockIds: [legacyChange.blocks[0].id],
    },
    409,
  );
  assert.match(refusal.error, /必須検査/);
  assert.deepEqual(saved(legacyChange.id).approvals, []);
  assert.equal(git(project.directory, 'show', ':note.txt'), 'initial\n');
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
});
