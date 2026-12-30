import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chosen,
  comparison,
  fingerprint,
  generated,
  sources,
  validateSnapshot,
} from '../../../app/core/chat-plan.mjs';
import { answer, clear, problem } from '../../helpers/chat-candidates.mjs';
import { answer as patch } from '../../helpers/ai-provider.mjs';
const snapshot = {
  projectId: 'p',
  version: 'x',
  selectionRevision: 0,
  issues: [],
  evidence: ['spec', 'viewpoint', 'rule'].map((kind) => ({
    id: kind,
    sourceId: kind,
    kind,
    version: 'v',
    excerpt: '本文',
    ...(kind === 'viewpoint' ? { checklistId: kind, itemId: 'same' } : {}),
  })),
};
const paths = ['note.txt'];
const read = (data) => comparison(JSON.stringify(data), snapshot, paths);

test('矛盾・曖昧・根拠不足は質問と解消案を必須とし、候補選択を拒否', () => {
  for (const status of ['conflict', 'ambiguous', 'insufficient']) {
    const result = read(problem(status));
    assert.equal(result.status, status);
    assert.throws(() => read({ ...result, candidates: clear.candidates }));
    assert.throws(() => read({ ...result, findings: [] }));
    const row = {
      resultId: 'r',
      projectId: 'p',
      chatStage: 'compare',
      status: 'compared',
      targetPaths: paths,
      snapshot,
      comparison: result,
      binding: 'v',
      comparisonHash: fingerprint(['v', snapshot, result]),
    };
    assert.throws(() => chosen({ id: 'p', aiResults: [row] }, 'r', 'C1'));
  }
  assert.throws(() => read({ ...clear, findings: problem('ambiguous').findings }));
  assert.throws(() =>
    comparison(JSON.stringify(clear).replace('{', '{"status":"clear",'), snapshot, paths),
  );
  assert.throws(() => read({ ...clear, extra: 'hidden' }));
});
test('選択案・実差分・フロー構造・理由・根拠を検査する', () => {
  const [candidate] = read(clear).candidates;
  const validate = (data) => generated(JSON.stringify(data), snapshot, candidate, 'C1');
  const ok = answer(patch.patch, ['理由']);
  assert.deepEqual(validate(ok).blocks[0].evidenceIds, ['spec', 'viewpoint', 'rule']);
  assert.throws(() => validate({ ...ok, candidateId: 'C2' }));
  assert.throws(() => validate({ ...ok, patch: patch.patch.replaceAll('note.txt', 'other.txt') }));
  for (const wrong of [
    { path: 'other' },
    { hunkIndex: 1 },
    { functionName: '別関数' },
    { evidenceIds: ['E1', 'E2'] },
    { evidenceIds: ['E1', 'E1', 'E2', 'E3'] },
    { beforeFlow: { nodes: [], edges: [] } },
    { afterFlow: { ...ok.blocks[0].afterFlow, edges: [{ from: 'a', to: 'b', label: '条件' }] } },
    { reason: 'password=hidden' },
    { tests: [] },
  ]) {
    assert.throws(() => validate({ ...ok, blocks: [{ ...ok.blocks[0], ...wrong }] }));
  }
});
test('観点表と項目は同じ根拠に限定し、旧世代・未記録・不正な世代を拒否', () => {
  assert.doesNotMatch(JSON.stringify(sources(snapshot)), /selectionRevision|itemId|sourceId/);
  for (const wrong of [{ checklistId: 'other' }, { itemId: null }, { checklistId: null }]) {
    const data = structuredClone(snapshot);
    Object.assign(data.evidence[1], wrong);
    assert.throws(() => sources(data));
  }
  const data = structuredClone(snapshot);
  data.evidence.push({ ...data.evidence[1], id: 'other', sourceId: 'other', checklistId: 'other' });
  const generatedAnswer = answer(patch.patch, ['理由']);
  generatedAnswer.blocks[0].evidenceIds = ['E1', 'E4', 'E3'];
  assert.throws(() => generated(JSON.stringify(generatedAnswer), data, clear.candidates[0], 'C1'));
  for (const selectionRevision of [undefined, -1, 2, '0', null]) {
    assert.throws(() => validateSnapshot({ activeProjectId: 'p', selectionRevision }, snapshot));
  }
});

test('各案・各ブロックに全規約を要求し、合格と不一致の併記を拒否する', () => {
  const extra = structuredClone(snapshot);
  extra.evidence.push({ ...extra.evidence[2], id: 'rule2' });
  assert.throws(() => comparison(JSON.stringify(clear), extra, paths));
  const candidate = structuredClone(clear.candidates[0]);
  const result = answer(patch.patch, ['理由']);
  candidate.evidenceIds.push('E4');
  const check = () => generated(JSON.stringify(result), extra, candidate, 'C1');
  assert.throws(check);
  result.blocks[0].evidenceIds = candidate.evidenceIds;
  const verdict = { ok: true, difference: '不一致', fix: '要修正' };
  result.blocks[0].checks.push(verdict);
  assert.throws(check);
  verdict.fix = '不要';
  assert.throws(check);
  verdict.difference = '一致';
  assert.doesNotThrow(check);
});
