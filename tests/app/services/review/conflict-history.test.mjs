import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, proposeAnswer } from '../../../../app/services/review/conflicts.mjs';
import { lineEdits, plain } from '../../../../app/services/review/conflict-text.mjs';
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

const never = () => () => assert.fail('資料は保存しない');
const approval = (plan) => ({
  taskId: 'T', recordId: plan.id, version: plan.version, impact: plan.impact.digest, approved: true,
});

test('依頼文の修正は、再照合した後も、文が反映した直後と同じなら承認して元に戻せる', () => {
  const later = compared('B', [], { request: '一\n二の次\n三' });
  const { project } = fixed(later);
  const [{ id }] = history(project, 'T');
  assert.deepEqual(history(project, '別のタスク'), []);
  const plan = undoPlan(project, later, 'T', id, never);
  assert.deepEqual([plan.possible, plan.line], [true, 2]);
  assert.equal(project.conflictFixes.B, undefined);
  const body = approval(plan);
  assert.throws(() => undo(project, later, { ...body, approved: false }, never), /承認/);
  undo(project, later, body, never);
  assert.equal(project.conflictFixes.B.request, '一\n二\n三');
  assert.throws(() => undo(project, later, body, never), /すでに元に戻して/);
});

test('文が反映した直後と違うとき、対象がないとき、古い記録のときは、理由と前後の文を示して戻さない', () => {
  const refuse = (row, reason, change = () => {}) => {
    const { project, row: first } = fixed(...(row ? [row] : []));
    const now = row ?? first;
    change(project, now);
    const kept = JSON.stringify(project);
    const [{ id }] = history(project, 'T');
    const plan = undoPlan(project, now, 'T', id, never);
    assert.deepEqual([plan.possible, plan.before, plan.after], [false, '二', '二の次']);
    assert.match(plan.reason, reason);
    assert.throws(() => undo(project, now, { taskId: 'T', recordId: id, approved: true }, never), reason);
    assert.equal(JSON.stringify(project), kept);
  };
  for (const request of ['一\n二の次\n三\n追記', '一\n二の次\n\n三', '一\n二の次\n三\n', '一\r\n二の次\r\n三', '三'])
    refuse(compared('B', [], { request }), /別の変更が入っています.*自動では戻しません/);
  refuse(compared('B', [], { request: undefined }), /見つかりません/);
  // 反映の直前と直後を確かめる情報がない、以前の記録。
  refuse(null, /確かめる記録がない/, (project) => delete project.conflictFixes.A.applied[0].exact);
  // 記録した文では反映の直前の文に戻らないときも、書き換えない。
  refuse(null, /完全に同じ文には戻せません/, (project) => (project.conflictFixes.A.applied[0].exact.from = 'x'));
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

test('資料を添付しただけのタスクも、影響するタスクに示す', () => {
  const attached = compared('B', [], { taskId: 'U', materials: { sourceIds: ['ADD', 'PLAN'], paths: [] } });
  const project = { tasks: [{ id: 'T', title: '作業' }, { id: 'U', title: '添付だけの作業' }], aiResults: [attached] };
  const look = (kind, sourceId) => effects(project, 'T', [{ kind, sourceId }], () => {}).tasks.map((x) => x.title);
  assert.deepEqual(look('spec', 'ADD'), ['添付だけの作業']);
  assert.deepEqual(look('design', 'PLAN'), ['添付だけの作業']);
  assert.deepEqual([look('spec', 'OTHER'), look('rule', 'ADD')], [[], []]);
});

// 依頼文を続けて直し、選んだ順に戻す。
function editor(text) {
  const row = compared('A', [finding('割引', 'E1')], { request: text });
  const project = { tasks: [], aiResults: [row] };
  const now = () => project.conflictFixes?.A?.request ?? text;
  const save = () => () => assert.fail('資料は保存しない');
  const put = (after, pick = () => true) => {
    const edits = lineEdits(plain(now()), after).map((e) => ({ ...e, conflicts: ['F1'], target: 'request', reason: '理由' }));
    const proposal = proposeAnswer(project, row, [], { edits, unresolved: [] }, 'Claude');
    const ids = proposal.edits.filter((_, i) => pick(i)).map((e) => e.id);
    if (ids.length) apply(project, row, { proposalId: proposal.id, edits: ids, approved: true });
  };
  const records = () => project.conflictFixes.A.applied;
  const back = (record) => {
    const plan = undoPlan(project, row, 'T', record.id, save);
    if (plan.possible)
      undo(project, row, { taskId: 'T', recordId: record.id, version: plan.version, impact: plan.impact.digest, approved: true }, save);
    return plan;
  };
  return { now, put, records, back, project };
}

test('後の修正が残る間は新しい順を案内し、順に戻すと反映前の文に完全に戻る', () => {
  const s = editor('a\r\nb\r\n\r\nc');
  s.put('a\n\nc');
  s.put('a\nc');
  const [first, second] = s.records();
  const plan = s.back(first);
  assert.deepEqual([plan.possible, plan.before, s.now()], [false, 'a\nb', 'a\r\nc']);
  assert.match(plan.reason, /1件残っています.*新しい順に/);
  assert.ok(s.back(second).possible);
  assert.equal(s.now(), 'a\r\n\r\nc');
  assert.ok(s.back(first).possible);
  assert.equal(s.now(), 'a\r\nb\r\n\r\nc');
});

test('一度に反映した複数の変更も、新しい順に1件ずつ、そのつど完全に一致する文へ戻る', () => {
  const s = editor('a\nb\nc');
  s.put('x\nb\ny');
  const [first, second] = s.records();
  assert.match(s.back(first).reason, /新しい順に/);
  assert.ok(s.back(second).possible);
  assert.equal(s.now(), 'x\nb\nc');
  assert.ok(s.back(first).possible);
  assert.equal(s.now(), 'a\nb\nc');
});

test('文が一巡して同じに戻っても、後の修正より先に古い修正を戻さない', () => {
  const s = editor('a');
  for (const text of ['b', 'c', 'b']) s.put(text);
  const [first, second, third] = s.records();
  const plan = s.back(first);
  assert.equal(plan.possible, false);
  assert.match(plan.reason, /2件残っています.*新しい順に/);
  for (const [record, text] of [[third, 'c'], [second, 'b'], [first, 'a']]) {
    assert.ok(s.back(record).possible);
    assert.equal(s.now(), text);
  }
  // 後の修正が手で消され、反映した直後の文に戻っていれば、先の修正を戻せる。
  const t = editor('a');
  for (const text of ['b', 'c']) t.put(text);
  t.project.conflictFixes.A.request = 'b';
  assert.ok(t.back(t.records()[0]).possible);
  assert.equal(t.now(), 'a');
});

test('外からの変更と後の修正の両方があれば、両方を理由に示す', () => {
  const s = editor('a\nb\nc\nd');
  s.put('a\nc\nd');
  s.project.conflictFixes.A.request = 'x\nc\nd';
  s.put('x\nd');
  const [first, second] = s.records();
  assert.match(s.back(first).reason, /別の変更が入っています.*1件残っています.*自動では戻しません/);
  assert.ok(s.back(second).possible);
  assert.match(s.back(first).reason, /別の変更が入っています。今の文が/);
  assert.equal(s.now(), 'x\nc\nd');
});
