import { readFileSync } from 'node:fs';
import { setup, git, patch } from './review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { digest } from '../../app/core/patch.mjs';
import { handle } from '../../app/server/implementation.mjs';

// 本番の Git・取込・承認を通し、チャット候補と永続化だけを合成する。
export async function chatFixture(t, consistency, sample) {
  const from = sample?.from ?? Array.from({ length: 24 }, (_, i) => i + '\n').join('');
  const to = sample?.to ?? 'first\n' + from.replace('23\n', 'last\n');
  const target = sample?.path ?? 'note.txt';
  const { repo, aux, file } = setup(t, target, from);
  const root = context(repo).root;
  const task = { id: 'TASK-1', title: '変更', stepId: null, planId: null, specIds: ['SPEC-1'] };
  const rule = { id: 'RULE-1', text: '既存の形式を維持' };
  const instruction = {
    id: 'INSTRUCTION-1',
    taskId: task.id,
    instruction: '両端を変更',
    ai: 'Codex',
    ruleIds: [rule.id],
    policy: { allowedPaths: [target], deniedPaths: [], maxFiles: 1, maxLines: sample ? 8 : 3 },
  };
  const project = {
    id: 'PROJECT-1',
    name: '試験',
    directory: root,
    tasks: [task],
    records: [task],
    links: [],
    documents: [{ id: 'SPEC-1', title: '入力', type: 'SPEC', content: '# 節\n両端を変更' }],
    aiRules: { instructions: [instruction], rules: [rule] },
    checklists: [
      {
        id: 'CL-1',
        purpose: 'implementation',
        title: '実装',
        items: [{ id: 'IT-2', text: '両端を確認' }],
      },
    ],
  };
  const db = { activeProjectId: project.id, projects: [project], selectionRevision: 0 };
  const projectId = project.id,
    taskId = task.id;
  const refs = { projectId, taskId, ruleIds: [rule.id] };
  const collect = () =>
    consistency?.collectChatEvidence(db, refs) ?? {
      ...refs,
      selectionRevision: db.selectionRevision,
      issues: [],
      version: digest(project.documents[0].content),
      evidence: ['spec', 'viewpoint', 'rule'].map((kind, i) => ({
        id: digest(kind),
        kind,
        version: '1',
        sourceId: ['SPEC-1', 'CL-1', 'RULE-1'][i],
        location: '節 ' + i,
        excerpt: '確認 ' + i,
        ...(i === 1 ? { checklistId: 'CL-1', itemId: 'IT-2' } : {}),
      })),
    };
  let seq = 0;
  const tools = {
    readProjects: () => db,
    updateProjects: (_, fn) => fn(db),
    createId: () => 'CHANGE-' + ++seq,
    upsertRecord: (p, r) => p.records.push(r),
    linkRecords: (p, l) => p.links.push(l),
    assertStoredPolicySafe() {},
    assertStoredInstructionSafe() {},
    checkChanges() {},
    safeStoredInstructionForDisplay: structuredClone,
    assertAiInstructionCurrent() {},
    assertAiResultCurrent() {},
    getAiResult: (p, id) => p.aiResults.find((r) => r.resultId === id),
    listAiResults: (p) => p.aiResults,
    assertChatCandidateCurrent: (locked, { resultId }) => {
      if (locked !== db || resultId !== ids.resultId) throw new Error('候補が違います');
      return candidate;
    },
    validateChatEvidence:
      consistency?.validateChatEvidence ??
      ((locked, { snapshot }) => ({
        ok: locked === db && JSON.stringify(snapshot) === JSON.stringify(collect()),
        issues: [],
      })),
  };
  async function api(path, { body } = {}) {
    if (path === '/api/projects' || path === '/api/state')
      return { activeProjectId: db.activeProjectId, gitRoot: root };
    return structuredClone(
      await handle(
        { method: body ? 'POST' : 'GET', url: new URL(path, 'http://localhost'), body },
        tools,
      ),
    );
  }
  const call = (action, body) =>
    api('/api/implementation/' + action, { body: { projectId, taskId, ...body } });
  const impact = await call('impact', { targets: [{ file: target }] });
  const ids = {
    projectId,
    taskId,
    instructionId: instruction.id,
    resultId: 'RESULT-CHAT-1',
    analysisId: impact.id,
  };
  const blocks = [{ reason: '先頭の追加' }, { reason: '末尾の置換' }];
  project.aiResults = [
    {
      ...ids,
      ai: instruction.ai,
      evidenceRequired: true,
      chatStage: 'generate',
      comparisonId: 'comparison',
      candidateId: 'candidate',
      targetVersion: 'one',
      targetPaths: [target],
      text: JSON.stringify({
        patch: readFileSync(patch(aux, repo, from, to, undefined, target), 'utf8'),
        blocks,
      }),
    },
  ];
  const flow = {
    nodes: [
      { id: 'start', label: '判定', changed: false },
      { id: 'end', label: '<img>', changed: true },
    ],
    edges: [
      { from: 'start', to: 'end', label: 'はい' },
      { from: 'start', to: 'start', label: 'いいえ' },
    ],
  };
  const snapshot = collect();
  const candidate = {
    candidateId: 'candidate',
    comparisonId: 'comparison',
    snapshot,
    blocks: blocks.map(({ reason }, hunkIndex) => ({
      reason,
      hunkIndex,
      path: target,
      functionName: 'ファイル全体',
      tests: ['境界値'],
      impact: '表示',
      evidenceIds: snapshot.evidence.map((row) => row.id),
      beforeFlow: flow,
      afterFlow: flow,
    })),
  };
  const propose = (body = {}) =>
    call('propose', {
      instructionId: instruction.id,
      resultId: ids.resultId,
      checklistId: 'CL-1',
      itemId: 'IT-2',
      ...body,
    });
  const approve = (change, extra = {}) =>
    call('apply', {
      changeId: change.id,
      approved: true,
      gitRoot: root,
      selectionRevision: db.selectionRevision,
      digest: change.digest,
      blockIds: [change.blocks[0].id],
      ...extra,
    });
  const state = () => [
    git(repo, 'rev-parse', 'HEAD'),
    git(repo, 'show', ':' + target),
    readFileSync(file, 'utf8'),
    structuredClone(project.records),
  ];
  return { db, project, tools, candidate, collect, ids, api, propose, approve, state, from, to };
}
