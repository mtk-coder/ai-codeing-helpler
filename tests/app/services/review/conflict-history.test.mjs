import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, proposeAnswer } from '../../../../app/services/review/conflicts.mjs';
import { effects, history, outcome, requireSeen, undo, undoPlan } from '../../../../app/services/review/conflict-history.mjs';

const spec = (sourceId) => ({ kind: 'spec', sourceId, version: 'v' });
const finding = (part, ...evidenceIds) => ({ part, evidenceIds });
const compared = (resultId, findings, more = {}) => ({
  resultId, taskId: 'T', chatStage: 'compare', status: 'compared', request: '一\n二\n三', targetPaths: ['a.js'],
  comparison: { status: findings.length ? 'conflict' : 'clear', findings },
  snapshot: { ruleIds: ['R'], evidence: [spec('S'), spec('U')] }, ...more,
});
// 依頼文の1行を直して反映した案件。
function fixed(...later) {
  const row = compared('A', [finding('割引', 'E1'), finding('送料', 'E2')]);
  const project = { tasks: [{ id: 'T', title: '作業' }], aiResults: [row] };
  const edit = { conflicts: ['F1'], target: 'request', start: 2, before: '二', after: '二の次', reason: '理由' };
  const proposal = proposeAnswer(project, row, [], { edits: [edit], unresolved: [] }, 'Claude');
  apply(project, row, { proposalId: proposal.id, edits: [proposal.edits[0].id], approved: true });
  project.aiResults.push(...later);
  return { project, row };
}
const states = (now) => outcome(fixed(now).project, now).rows.map((r) => [r.state, r.reason ?? '']);

test('同じ条件で矛盾なしのときだけ消えたと言い、ほかは理由を示す', () => {
  const request = '一\n二の次\n三';
  const clear = (more) => compared('B', [], { request, ...more });
  assert.deepEqual(states(clear()).map(([s]) => s), ['gone', 'unknown']);
  for (const [more, reason] of [
    [{ request: '別の依頼' }, /依頼文/],
    [{ targetPaths: ['b.js'] }, /対象ファイル/],
    [{ targetScope: 'all' }, /対象ファイルの範囲/],
    [{ materials: { sourceIds: ['S'], paths: [] } }, /添付した資料/],
    [{ snapshot: { ruleIds: [], evidence: [spec('S'), spec('U')] } }, /規約/],
    [{ snapshot: { ruleIds: ['R'], evidence: [spec('U')] } }, /根拠の一部/],
  ]) {
    const [[state, text]] = states(clear(more));
    assert.equal(state, 'unknown');
    assert.match(text, reason);
  }
  // 根拠が違っても、同じ名前の矛盾は残っていると示す。
  assert.deepEqual(states(compared('B', [finding('割引', 'E2')], { request })).map(([s]) => s), ['remains', 'remains']);
  assert.deepEqual(states(compared('B', [finding('端数', 'E2')], { request })).map(([s]) => s), ['unknown', 'remains']);
});

test('依頼文の修正は、再照合した後の依頼文からも承認して元に戻せる', () => {
  const later = compared('B', [], { request: '一\n二の次\n三\n追記' });
  const { project } = fixed(later);
  const [{ id }] = history(project, 'T');
  assert.deepEqual(history(project, '別のタスク'), []);
  const save = () => () => assert.fail('資料は保存しない');
  const plan = undoPlan(project, later, 'T', id, save);
  assert.deepEqual([plan.possible, plan.changed, plan.line], [true, true, 2]);
  assert.equal(project.conflictFixes.B, undefined);
  const body = { taskId: 'T', recordId: id, version: plan.version, impact: plan.impact.digest, approved: true };
  assert.throws(() => undo(project, later, { ...body, approved: false }, save), /承認/);
  undo(project, later, body, save);
  assert.equal(project.conflictFixes.B.request, '一\n二\n三\n追記');
  assert.throws(() => undo(project, later, body, save), /すでに元に戻して/);
});

test('影響の確認は案件を変えず、増えるタスクが変われば古い確認を使わない', () => {
  const project = { tasks: [{ id: 'T', title: '作業', specIds: ['S'] }, { id: 'U', title: '別' }] };
  const look = (title) =>
    effects(project, 'T', [{ kind: 'spec', sourceId: 'S' }], (copy) => copy.tasks.push({ id: 'N', title }));
  const first = look('要確認');
  assert.equal(project.tasks.length, 2);
  assert.deepEqual([first.created, first.tasks], [['要確認'], [{ id: 'T', title: '作業', current: true }]]);
  requireSeen(look('要確認'), first.digest);
  assert.throws(() => requireSeen(look('別の要確認'), first.digest), /確かめた時から変わりました/);
});
