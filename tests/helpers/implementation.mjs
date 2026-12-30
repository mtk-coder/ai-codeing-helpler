import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync } from 'node:fs';
import { setup, git, patch } from './review.mjs';
import { handle } from '../../app/server/implementation.mjs';
import { checkChanges } from '../../app/core/ai-rules.mjs';

export function fixture(t) {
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

export async function aiFixture(t) {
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
