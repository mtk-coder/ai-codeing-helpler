import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { context, snapshot } from '../../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import { launch, git } from '../../helpers/review.mjs';
import { fixture, aiFixture } from '../../helpers/implementation.mjs';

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
