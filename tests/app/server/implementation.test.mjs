import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { context, snapshot } from '../../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import { launch, setup, git, patch } from '../../helpers/review.mjs';
import { handle } from '../../../app/server/implementation.mjs';
import * as aiResults from '../../../app/core/ai-results.mjs';

function fixture(t) {
  const from = Array.from({ length: 24 }, (_, i) => i + '\n').join('');
  const to = 'new\n' + from.replace('23\n', 'end\n');
  const { repo, aux, file } = setup(t, 'note.txt', from);
  const task = {
    id: 'TASK-1',
    title: '変更',
    status: 'pending',
    dependsOn: [],
    stepId: 'STEP-1',
    planId: 'PLAN-1',
    specIds: ['SPEC-1'],
  };
  const project = {
    id: 'PROJECT-1',
    directory: repo,
    tasks: [task],
    plans: [{ id: 'PLAN-1', steps: [{ id: 'STEP-1' }] }],
    records: [task],
    links: [],
    checklists: [
      { id: 'CHECKLIST-1', purpose: 'implementation', items: [{ id: 'ITEM-1', text: '範囲' }] },
    ],
    aiRules: {
      instructions: [
        {
          id: 'INSTRUCTION-1',
          ai: 'Codex',
          instruction: '修正',
          taskId: task.id,
          policy: { maxLines: 3 },
        },
      ],
    },
  };
  const db = { selectionRevision: 1, projects: [project], activeProjectId: project.id };
  let n = 0;
  const tools = {
    readProjects: () => db,
    updateProjects: (_, fn) => fn(db),
    createId: () => 'CHANGE-' + ++n,
    upsertRecord: (p, r) => p.records.push(r),
    linkRecords: (p, l) => p.links.push(l),
    checkChanges: () => {},
    assertStoredPolicySafe: () => {},
    assertStoredInstructionSafe: () => {},
    safeStoredInstructionForDisplay: structuredClone,
  };
  const call = (path, data = {}) =>
    handle(
      {
        method: path ? 'POST' : 'GET',
        url: new URL('http://localhost/api/implementation' + (path ? '/' + path : '')),
        body: { projectId: project.id, taskId: task.id, ...data },
      },
      tools,
    );
  const propose = {
    patch: readFileSync(patch(aux, repo, from, to), 'utf8'),
    instructionId: 'INSTRUCTION-1',
    checklistId: 'CHECKLIST-1',
    annotations: ['先頭', '末尾'].map((reason) => ({ reason, itemId: 'ITEM-1' })),
  };
  const impact = () => call('impact', { targets: [{ file: 'note.txt' }] });
  const approval = (r) => ({
    gitRoot: repo,
    changeId: r.id,
    selectionRevision: 1,
    digest: r.digest,
    blockIds: [r.blocks[0].id],
    approved: true,
  });
  return { project, task, tools, call, impact, propose, approval, repo, file, from, to };
}
test('表示した Git ルートが未確認・不一致なら部分承認の前後とも Git と履歴を維持する', async (t) => {
  const { project, call, impact, propose, approval, repo, file } = fixture(t);
  await impact();
  const change = await call('propose', propose);
  const state = () => [snapshot(context(repo)), readFileSync(file, 'utf8'), structuredClone(project)];
  for (let i = 0; i < 2; i++) {
    const before = state();
    for (const gitRoot of [undefined, null, '', join(repo, 'different')]) {
      await assert.rejects(call('apply', { ...approval(change), gitRoot }), /承認先|作業対象/);
      assert.deepEqual(state(), before);
    }
    await call('apply', approval(change));
  }
  assert.equal(change.approvals.length, 2);
});

test('rechecks current dependencies before each approval without changing the worktree or index on rejection', async (t) => {
  const { project, task, call, impact, propose, approval, repo, file, from, to } = fixture(t);
  const prior = { id: 'TASK-prior', planId: task.planId, status: 'done', dependsOn: [] };
  project.tasks.push(prior);
  task.dependsOn = [prior.id];
  await impact();
  const change = await call('propose', propose);
  const request = { ...approval(change), dependsOn: [], blockedBy: [] };
  const tree = git(repo, 'write-tree');
  prior.status = 'awaiting_approval';
  await assert.rejects(call('apply', request), /先行.*TASK-prior/);
  assert.deepEqual((await call()).tasks[0].blockedBy, [prior.id]);
  assert.equal(readFileSync(file, 'utf8'), from);
  assert.equal(git(repo, 'write-tree'), tree);
  assert.deepEqual(change.approvals, []);
  prior.status = 'done';
  await call('apply', request);
  const partial = git(repo, 'write-tree');
  task.dependsOn.push('TASK-added');
  project.tasks.push({ id: 'TASK-added', planId: 'PLAN-other', status: 'done', dependsOn: [] });
  await assert.rejects(call('apply', approval(change)), /TASK-added/);
  assert.equal(readFileSync(file, 'utf8'), 'new\n' + from);
  assert.equal(git(repo, 'write-tree'), partial);
  assert.equal(change.approvals.length, 1);
  project.tasks.at(-1).planId = task.planId;
  assert.deepEqual((await call()).tasks[0].blockedBy, []);
  await call('apply', approval(change));
  assert.equal(readFileSync(file, 'utf8'), to);
  assert.equal(git(repo, 'show', ':note.txt'), to);
  assert.equal(change.status, 'applied');
});

test('partial approval checks actual counts, stages only selected lines and invalidates the old digest', async (t) => {
  const { project, tools, call, impact, propose, approval, repo, file, from, to } = fixture(t);
  await assert.rejects(call('propose', propose), /分析/);
  await impact();
  const r = await call('propose', propose);
  assert.equal(project.links[0].toId, r.id);
  assert.equal(r.stepId, 'STEP-1');
  assert.equal(readFileSync(file, 'utf8'), from);
  const head = git(repo, 'rev-parse', 'HEAD');
  const first = approval(r);
  let checked;
  tools.checkChanges = (policy, changes) => {
    checked = { policy, changes };
  };
  await call('apply', first);
  assert.deepEqual(checked, {
    policy: { maxLines: 3 },
    changes: [{ path: 'note.txt', added: 1, removed: 0 }],
  });
  assert.equal(git(repo, 'show', ':note.txt'), 'new\n' + from);
  assert.equal(r.approvals[0].blocks[0].itemId, 'ITEM-1');
  await assert.rejects(call('apply', first), /再確認/);
  await call('apply', approval(r));
  assert.equal(readFileSync(file, 'utf8'), to);
  assert.equal(r.status, 'applied');
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
});
test('refuses invalid tasks, missing references, superseded proposals, unchecked consent and policy violations', async (t) => {
  const { project, task, tools, call, impact, propose, approval, repo } = fixture(t);
  task.stepId = 'STEP-2';
  await assert.rejects(impact(), /工程/);
  task.stepId = null;
  task.planId = null;
  await impact();
  await assert.rejects(call('propose', { ...propose, checklistId: 'other' }), /観点表/);
  const prior = await call('propose', propose);
  const r = await call('propose', propose);
  assert.equal(r.stepId, null);
  await assert.rejects(call('apply', approval(prior)), /再確認/);
  const a = approval(r);
  await assert.rejects(call('apply', { ...a, approved: false }), /承認/);
  tools.checkChanges = () => {
    throw new Error('上限超過');
  };
  await assert.rejects(call('apply', a), /上限超過/);
  assert.equal((await call()).changes.at(-1).blockedReason, '上限超過');
  delete tools.checkChanges;
  await assert.rejects(call('apply', a), /検証/);
  project.checklists[0].items[0].text = '別項目';
  await assert.rejects(call('apply', a), /変更/);
  project.checklists[0].deletedAt = 'today';
  await assert.rejects(call('apply', a), /観点表/);
  assert.equal((await call()).checklists.length, 0);
  delete project.aiRules;
  await assert.rejects(call('apply', a), /指示/);
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.equal(await call('unknown'), undefined);
});

test('requires the proposal and its actual files to match the current analysis', async (t) => {
  const { call, impact, propose, approval, repo, from, file } = fixture(t);
  writeFileSync(join(repo, 'other.js'), 'other');
  git(repo, 'add', 'other.js');
  await impact();
  const r = await call('propose', propose);
  const other = await call('impact', { targets: [{ file: 'other.js' }] });
  assert.notEqual(other.id, r.impact.id);
  await assert.rejects(call('apply', approval(r)), /分析/);
  await assert.rejects(call('propose', propose), /note.txt/);
  assert.equal(readFileSync(file, 'utf8'), from);
  assert.equal(git(repo, 'show', ':note.txt'), from);
  await impact();
  await assert.rejects(call('apply', approval(r)), /分析/);
  const fresh = await call('propose', propose);
  await call('apply', approval(fresh));
  assert.equal(git(repo, 'show', ':note.txt'), 'new\n' + from);
});

test('accepts the Git root with Windows case aliases but rejects nested directories', async (t) => {
  const { project, repo, impact } = fixture(t);
  if (process.platform === 'win32') project.directory = repo.toUpperCase();
  await impact();
  project.directory = join(repo, 'subdir');
  mkdirSync(project.directory);
  await assert.rejects(impact(), /Git ルート/);
});

import { checkChanges } from '../../../app/core/ai-rules.mjs';

async function aiFixture(t) {
  const f = fixture(t);
  const { repo, project, tools, call, propose } = f;
  const other = join(repo, 'second.txt');
  writeFileSync(other, 'context\n');
  git(repo, 'add', 'second.txt');
  const targetPaths = ['note.txt', 'second.txt'];
  const analysis = await call('impact', { targets: targetPaths.map((file) => ({ file })) });
  const policy = { allowedPaths: targetPaths, deniedPaths: [], maxFiles: 1, maxLines: 3 };
  project.aiRules.instructions[0].policy = policy;
  const result = {
    resultId: 'result',
    projectId: project.id,
    taskId: f.task.id,
    instructionId: propose.instructionId,
    ai: 'Codex',
    analysisId: analysis.id,
    targetVersion: 'v1',
    targetPaths,
    text: JSON.stringify({
      patch: propose.patch,
      blocks: propose.annotations.map(({ reason }) => ({ reason })),
    }),
  };
  Object.assign(tools, {
    checkChanges,
    listAiResults: () => [result],
    getAiResult: () => result,
    assertAiInstructionCurrent: (p, id) => {
      assert.equal(p, project);
      assert.equal(id, result.resultId);
    },
    assertAiResultCurrent: (p, id) => {
      assert.equal(p, project);
      assert.equal(id, result.resultId);
    },
  });
  const request = {
    instructionId: propose.instructionId,
    resultId: result.resultId,
    checklistId: propose.checklistId,
    itemId: 'ITEM-1',
  };
  return {
    ...f,
    other,
    result,
    policy,
    request,
    save: (extra) => call('propose', { ...request, ...extra }),
  };
}

test('旧表の案件 ID 未指定は許容し、空白・別案件・廃止済みは除外する', async (t) => {
  const { project, call } = fixture(t);
  const original = project.checklists[0];
  const owners = [undefined, null, '', project.id, ' ', 'another'];
  project.checklists = owners.map((projectId, i) => ({ ...original, id: String(i), projectId }));
  for (const retired of [undefined, null, ['1']]) {
    project.retiredChecklistIds = retired;
    const ids = (await call()).checklists.map((table) => table.id);
    assert.deepEqual(ids, retired ? ['0', '2', '3'] : ['0', '1', '2', '3']);
  }
});

test('案件外・廃止済みの観点表は一覧と手動・AI 提案の両方から除外する', async (t) => {
  const { project, task, repo, file, propose, request } = await aiFixture(t);
  const c = context(repo);
  task.specIds = [];
  const table = project.checklists[0];
  project.checklists.push(
    { ...table, id: 'CHECK-b', projectId: 'PROJECT-other' },
    { ...table, id: 'CHECK-retired' },
    { ...table, id: 'CHECK-deleted', deletedAt: '2026-12-01' },
  );
  project.retiredChecklistIds = ['CHECK-retired'];
  updateProjects(c, (db) => {
    db.activeProjectId = project.id;
    db.projects.push(project);
  });
  const { url, request: send } = await launch(t, repo);
  const state = () => [snapshot(c), readFileSync(file, 'utf8'), readProjects(c)];
  const before = state();
  const view = await (await send('/api/implementation')).json();
  assert.deepEqual(view.checklists.map((row) => row.id), [table.id]);
  for (const checklistId of ['CHECK-b', 'CHECK-retired', 'CHECK-deleted']) {
    for (const source of [propose, request]) {
      const response = await send('/api/implementation/propose', {
        method: 'POST',
        headers: { Origin: url.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: project.id, taskId: task.id, ...source, checklistId }),
      });
      assert.equal(response.status, 409);
      assert.match((await response.json()).error, /観点表/);
    }
  }
  assert.deepEqual(state(), before);
});

test('AI 結果を明示取込し、未変更の送信対象も照合して連続部分承認する', async (t) => {
  const { tools, call, approval, repo, file, other, from, to, save, result } = await aiFixture(t);
  const head = git(repo, 'rev-parse', 'HEAD');
  const tree = git(repo, 'write-tree');
  const [row] = (await call()).aiResults;
  assert.equal(row.resultId, result.resultId);
  assert.ok(!('text' in row) && !('targetPaths' in row));
  const change = await save();
  assert.equal(change.resultId, result.resultId);
  assert.equal(change.instructionId, result.instructionId);
  assert.deepEqual(
    change.blocks.map((b) => b.reason),
    ['先頭', '末尾'],
  );
  assert.equal(readFileSync(file, 'utf8'), from);
  assert.equal(git(repo, 'write-tree'), tree);
  await assert.rejects(save(), /取込済み/);
  const verify = tools.assertAiResultCurrent;
  tools.assertAiResultCurrent = () => {
    throw new Error('古い版');
  };
  await assert.rejects(call('apply', approval(change)), /古い版/);
  tools.assertAiResultCurrent = verify;
  await call('apply', approval(change));
  assert.equal(readFileSync(file, 'utf8'), 'new\n' + from);
  tools.assertAiResultCurrent = () => {
    throw new Error('旧版を再使用');
  };
  const partial = git(repo, 'write-tree');
  git(repo, 'update-index', '--assume-unchanged', 'second.txt');
  writeFileSync(other, 'external\n');
  await assert.rejects(call('apply', approval(change)), /対象版/);
  assert.equal(git(repo, 'write-tree'), partial);
  writeFileSync(other, 'context\n');
  const saved = change.expectedTargets;
  delete change.expectedTargets;
  await assert.rejects(call('apply', approval(change)), /対象版/);
  change.expectedTargets = saved;
  await call('apply', approval(change));
  assert.equal(readFileSync(file, 'utf8'), to);
  assert.equal(change.targetVersion, 'v1');
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
});

test('AI 取込は参照不一致、対象外、規模超過、規約違反、古い対象版を拒否する', async (t) => {
  const { tools, call, save, project, policy, result, repo, from, file } = await aiFixture(t);
  const tree = git(repo, 'write-tree');
  for (const key of [
    'resultId',
    'projectId',
    'taskId',
    'instructionId',
    'ai',
    'analysisId',
    'targetVersion',
    'targetPaths',
  ]) {
    const original = result[key];
    result[key] = key === 'targetVersion' ? null : 'other';
    await assert.rejects(save(), /結果/);
    result[key] = original;
  }
  await assert.rejects(save({ patch: 'fake' }), /参照/);
  await assert.rejects(save({ itemId: 'other' }), /観点/);
  await assert.rejects(save({ projectId: 'p2' }), /プロジェクト/);
  const original = result.targetPaths;
  result.targetPaths = ['second.txt'];
  await assert.rejects(save(), /送信対象外/);
  result.targetPaths = original;
  policy.maxLines = 2;
  await assert.rejects(save(), /上限/);
  policy.maxLines = 3;
  policy.deniedPaths = ['note.txt'];
  await assert.rejects(save(), /許可/);
  policy.deniedPaths = [];
  tools.assertAiResultCurrent = () => {
    throw new Error('対象版');
  };
  await assert.rejects(save(), /対象版/);
  delete tools.getAiResult;
  await assert.rejects(save(), /結果/);
  assert.equal((await call()).changes.length, 0);
  assert.equal(project.links.length, 0);
  assert.equal(readFileSync(file, 'utf8'), from);
  assert.equal(git(repo, 'write-tree'), tree);
});

test('Codex の保存結果は同じ案件・選択範囲・対象版・指示版で一度だけ取り込める', async (t) => {
  const { project, task, policy, tools, result, save, repo, file, other } = await aiFixture(t);
  Object.assign(tools, aiResults);
  const [instruction] = project.aiRules.instructions;
  Object.assign(instruction, { ruleIds: ['RULE-1'], templateId: 'TEMPLATE-1' });
  project.aiRules.rules = [{ id: 'RULE-1', text: '規約' }];
  project.aiRules.templates = [{ id: 'TEMPLATE-1', text: '雛形' }];
  const selected = (path) => {
    const { targetPaths, targetVersion } = aiResults.snapshotTargets(project, task.id, policy, [path]);
    return { targetPaths, targetVersion };
  };
  const row = {
    ...result,
    ...selected('note.txt'),
    status: 'success',
    instructionVersion: aiResults.instructionVersion(project, instruction),
  };
  const state = () => [snapshot(context(repo)), readFileSync(file), readFileSync(other)];
  const base = state();
  for (const [override, error] of [
    [{ projectId: 'PROJECT-2' }, /AI 結果/],
    [selected('second.txt'), /送信対象外/],
    [{ targetVersion: 'old' }, /版/],
    [{ instructionVersion: 'old' }, /版/],
  ]) {
    project.aiResults = [{ ...row, ...override }];
    const before = structuredClone(project);
    await assert.rejects(save(), error);
    assert.deepEqual(project, before);
  }
  project.aiResults = [row];
  const change = await save();
  assert.equal(change.resultId, row.resultId);
  await assert.rejects(save(), /取込済み/);
  assert.deepEqual(state(), base);
});

test('AI 指示版の照合不能・変更は初回も部分適用後も提案を変更せず拒否する', async (t) => {
  const { tools, call, approval, save, repo, file, project } = await aiFixture(t);
  const change = await save();
  const check = tools.assertAiInstructionCurrent;
  for (let i = 0; i < 2; i++) {
    const state = () => [
      git(repo, 'write-tree'),
      readFileSync(file, 'utf8'),
      structuredClone(project.records),
    ];
    const before = state();
    delete tools.assertAiInstructionCurrent;
    await assert.rejects(call('apply', approval(change)), /指示の版/);
    tools.assertAiInstructionCurrent = () => {
      throw new Error('指示版が不一致');
    };
    await assert.rejects(call('apply', approval(change)), /指示版が不一致/);
    assert.deepEqual(state(), before);
    tools.assertAiInstructionCurrent = check;
    await call('apply', approval(change));
  }
  assert.equal(change.status, 'applied');
});

test('保存済みでも余剰キー・重複キー・型違反を含む応答は取り込めない', async (t) => {
  const { save, result, project } = await aiFixture(t);
  const text = result.text;
  for (const invalid of [
    text.replace('{', '{"command":"x",'),
    text.replace('{"reason"', '{"reason":"x","reason"'),
    text.replace('"先頭"', '123'),
  ]) {
    result.text = invalid;
    await assert.rejects(save(), /AI 結果/);
  }
  assert.equal(
    project.records.some((r) => r.resultId === result.resultId),
    false,
  );
});

// AI 指示側が導入された構成では実際のロック・登録簿・HTTP 応答も検証する。
const provider = new URL('../../../app/core/ai-results.mjs', import.meta.url);
test(
  '指示の参照元が変更・削除されたら HTTP 409 で Git と履歴を維持する',
  { skip: !existsSync(provider) },
  async (t) => {
    const { snapshotTargets, instructionVersion } = await import(provider);
    const { project, task, repo, file, request, result, approval, to } = await aiFixture(t);
    const c = context(repo);
    task.specIds = [];
    const instruction = project.aiRules.instructions[0];
    Object.assign(instruction, { ruleIds: ['RULE-1'], templateId: 'TEMPLATE-1', ai: 'Claude' });
    const rule = { id: 'RULE-1', text: '規約' };
    const template = { id: 'TEMPLATE-1', text: '雛形' };
    Object.assign(project.aiRules, { rules: [rule], templates: [template] });
    const { targetVersion, targetPaths } = snapshotTargets(project, task.id, instruction.policy, [
      'note.txt',
    ]);
    project.aiResults = [
      {
        ...result,
        ai: instruction.ai,
        status: 'success',
        targetVersion,
        targetPaths,
        instructionVersion: instructionVersion(project, instruction),
      },
    ];
    updateProjects(c, (db) => {
      db.activeProjectId = project.id;
      db.projects.push(project);
    });
    const { url, request: send } = await launch(t, repo);
    const post = (action, data) =>
      send('/api/implementation/' + action, {
        method: 'POST',
        headers: { Origin: url.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: project.id, taskId: task.id, ...data }),
      });
    const proposed = await post('propose', request);
    assert.equal(proposed.status, 200);
    let change = await proposed.json();
    const state = () => [snapshot(c), readFileSync(file, 'utf8'), readProjects(c)];
    for (let i = 0; i < 2; i++) {
      const original = readProjects(c).projects[0];
      for (const select of [
        (p) => p.aiRules.rules,
        (p) => p.aiRules.templates,
        (p) => p.aiRules.instructions,
        (p) => p.records,
        (p) => p.tasks,
      ]) {
        for (const remove of [false, true]) {
          updateProjects(c, (db) => {
            const rows = select(db.projects[0]);
            if (remove) rows.shift();
            else if (rows[0].id === task.id) {
              db.projects[0].tasks[0].title = '改訂';
              db.projects[0].records[0].title = '改訂';
            } else if (rows[0].id === instruction.id) rows[0].instruction = '改訂';
            else rows[0].text = '改訂';
          });
          const before = state();
          const rejected = await post('apply', approval(change));
          assert.equal(rejected.status, 409);
          assert.deepEqual(state(), before);
          updateProjects(c, (db) => {
            db.projects[0] = original;
          });
        }
      }
      const applied = await post('apply', approval(change));
      assert.equal(applied.status, 200);
      change = await applied.json();
    }
    assert.equal(change.approvals.length, 2);
    assert.equal(git(repo, 'show', ':note.txt'), to);
  },
);

test('保存済み指示の検査不能時に生データや検査例外を返さない', async (t) => {
  const { project, tools, call, save, propose } = await aiFixture(t);
  const before = structuredClone(project);
  const marker = 'synthetic-hidden-value';
  for (const checker of [
    undefined,
    () => {
      throw new Error(marker);
    },
  ]) {
    tools.assertStoredPolicySafe = checker;
    const view = await call();
    assert.deepEqual(view.instructions, []);
    assert.deepEqual(view.aiResults, []);
    for (const action of [() => save(), () => call('propose', propose)])
      await assert.rejects(
        action(),
        (e) => e.message.includes('規約パス') && !e.message.includes(marker),
      );
    assert.deepEqual(project, before);
  }
  tools.assertStoredPolicySafe = () => {};
  for (const checker of [
    undefined,
    () => {
      throw new Error(marker);
    },
  ]) {
    tools.assertStoredInstructionSafe = checker;
    const view = await call();
    assert.deepEqual(view.instructions, []);
    assert.deepEqual(view.aiResults, []);
    await assert.rejects(
      save(),
      (e) => e.message.includes('指示本文') && !e.message.includes(marker),
    );
    await assert.rejects(call('propose', propose), /指示本文/);
    assert.deepEqual(project, before);
  }
  tools.assertStoredInstructionSafe = () => {};
  tools.safeStoredInstructionForDisplay = () => null;
  await assert.rejects(save(), /規約パス/);
  assert.deepEqual(project, before);
});

test('旧指示と CHANGE の複製は独立して検査し、表示・再保存・適用で漏らさない', async (t) => {
  const { project, task, repo, file, propose, approval } = fixture(t);
  const c = context(repo);
  task.specIds = [];
  const secret = 'sk-' + 'synthetic-key-12345678';
  const instruction = project.aiRules.instructions[0];
  instruction.policy = {
    allowedPaths: ['note.txt'],
    deniedPaths: ['secrets/', 'credentials.json'],
    maxFiles: 1,
    maxLines: 3,
  };
  updateProjects(c, (db) => {
    db.activeProjectId = project.id;
    db.projects.push(project);
  });
  const { url, request } = await launch(t, repo);
  const api = async (action, data, status = 200) => {
    const res = await request(
      '/api/implementation' + (action ? '/' + action : ''),
      action
        ? {
            method: 'POST',
            headers: { Origin: url.origin, 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectId: project.id, taskId: task.id, ...data }),
          }
        : {},
    );
    const raw = await res.text();
    assert.ok(!raw.includes(secret));
    assert.equal(res.status, status);
    return JSON.parse(raw);
  };
  await api('impact', { targets: [{ file: 'note.txt' }] });
  const change = await api('propose', propose);
  const state = () => [readFileSync(join(c.dir, 'projects.json')), snapshot(c), readFileSync(file)];
  const clean = readProjects(c).projects[0];
  for (const field of ['allowedPaths', 'deniedPaths', 'instruction']) {
    for (const copy of [true, false]) {
      updateProjects(c, (db) => {
        const p = (db.projects[0] = structuredClone(clean));
        const r = p.records.find((r) => r.id === change.id);
        const old = copy ? r.instruction : p.aiRules.instructions[0];
        if (field === 'instruction') old.instruction += ' ' + secret;
        else old.policy[field].push(secret);
      });
      const before = state();
      const view = await api();
      assert.equal(view.instructions.length, copy ? 1 : 0);
      assert.equal(view.changes.length, copy ? 0 : 1);
      if (!copy) {
        await api('propose', propose, 409);
        await api(
          'propose',
          {
            instructionId: instruction.id,
            resultId: 'RESULT-1',
            checklistId: propose.checklistId,
            itemId: 'ITEM-1',
          },
          409,
        );
      }
      await api('apply', approval(change), 409);
      assert.deepEqual(state(), before);
    }
  }
  updateProjects(c, (db) => {
    db.projects[0] = clean;
  });
  assert.equal((await api('apply', approval(change))).approvals.length, 1);
});
