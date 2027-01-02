import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { context, snapshot } from '../../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import { launch, git } from '../../helpers/review.mjs';
import * as aiResults from '../../../app/core/ai-results.mjs';
import { aiFixture } from '../../helpers/implementation.mjs';
import { applyInspection, overview } from '../../../app/services/inspection/checklists.mjs';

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

test('実装観点の変更で承認が止まり、戻して承認しても、レビューの結果を維持する', async (t) => {
  const { tools, call, approval, save, project } = await aiFixture(t);
  const change = await save();
  const inspect = (body) => applyInspection(project, body, tools);
  const purpose = 'review';
  const table = inspect({ action: 'create', title: '確認', purpose, items: [{ text: '範囲' }] });
  const { hash } = overview(project).targets.find((row) => row.id === change.id);
  const target = { purpose, checklistId: table.id, targetId: change.id, targetHash: hash };
  inspect({ action: 'select', ...target });
  const kept = () => assert.equal(overview(project).inspections[0].needsReview, false);
  kept();
  const [item] = project.checklists[0].items;
  const { text } = item;
  item.text = '別の観点';
  await assert.rejects(call('apply', approval(change)), /変更されました/);
  assert.match(change.blockedReason, /変更されました/);
  kept();
  item.text = text;
  for (const status of ['proposed', 'applied']) {
    await call('apply', approval(change));
    assert.equal(change.status, status);
    assert.ok(!('blockedReason' in change));
    kept();
  }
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

test(
  '指示の参照元が変更・削除されたら HTTP 409 で Git と履歴を維持する',
  async (t) => {
    const { snapshotTargets, instructionVersion } = aiResults;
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
