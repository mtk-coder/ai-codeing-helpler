import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { setup, git, patch } from '../../helpers/review.mjs';
import { handle } from '../../../app/server/implementation.mjs';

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
  const db = { projects: [project], activeProjectId: project.id };
  let n = 0;
  const tools = {
    readProjects: () => db,
    updateProjects: (_, fn) => fn(db),
    createId: () => 'CHANGE-' + ++n,
    upsertRecord: (p, r) => p.records.push(r),
    linkRecords: (p, l) => p.links.push(l),
    checkChanges: () => {},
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
    changeId: r.id,
    digest: r.digest,
    blockIds: [r.blocks[0].id],
    approved: true,
  });
  return { project, task, tools, call, impact, propose, approval, repo, file, from, to };
}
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
