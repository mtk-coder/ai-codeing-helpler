import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, proposeAnswer } from '../../../../app/services/review/conflicts.mjs';
import { lineEdits } from '../../../../app/services/review/conflict-text.mjs';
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

test('資料を添付しただけのタスクも、影響するタスクに示す', () => {
  const attached = compared('B', [], { taskId: 'U', materials: { sourceIds: ['ADD', 'PLAN'], paths: [] } });
  const project = { tasks: [{ id: 'T', title: '作業' }, { id: 'U', title: '添付だけの作業' }], aiResults: [attached] };
  const look = (kind, sourceId) => effects(project, 'T', [{ kind, sourceId }], () => {}).tasks.map((x) => x.title);
  assert.deepEqual(look('spec', 'ADD'), ['添付だけの作業']);
  assert.deepEqual(look('design', 'PLAN'), ['添付だけの作業']);
  assert.deepEqual([look('spec', 'OTHER'), look('rule', 'ADD')], [[], []]);
});

// 依頼文を続けて直し、選んだ順に戻す。断られた修正は、ほかを戻した後にもう一度試す。
function editor(text) {
  const row = compared('A', [finding('割引', 'E1')], { request: text });
  const project = { tasks: [], aiResults: [row] };
  const now = () => project.conflictFixes?.A?.request ?? text;
  const save = () => () => assert.fail('資料は保存しない');
  const put = (after, pick = () => true) => {
    const edits = lineEdits(now(), after).map((e) => ({ ...e, conflicts: ['F1'], target: 'request', reason: '理由' }));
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

test('隣り合う行の削除は、後の修正を先に戻すまで断り、行の順番を入れ替えない', () => {
  const s = editor('a\nb\n\nc');
  s.put('a\n\nc');
  s.put('a\nc');
  const [first, second] = s.records();
  const plan = s.back(first);
  assert.deepEqual([plan.possible, plan.before, s.now()], [false, 'a\nb', 'a\nc']);
  assert.match(plan.reason, /後から反映した修正を先に/);
  assert.ok(s.back(second).possible);
  assert.equal(s.now(), 'a\n\nc');
  assert.ok(s.back(first).possible);
  assert.equal(s.now(), 'a\nb\n\nc');
});

test('画面の外の変更で位置を確かめられない間の修正も、後の修正として先に戻す', () => {
  const s = editor('a\nb\nc\nd');
  s.put('a\nc\nd');
  s.project.conflictFixes.A.request = 'x\nc\nd';
  s.put('x\nd');
  s.project.conflictFixes.A.request = 'a\nd';
  const [first] = s.records();
  assert.match(s.back(first).reason, /後から反映した修正を先に/);
  assert.equal(s.now(), 'a\nd');
});

test('続けて直した2件は、どの順に戻しても、途中で承認していない行を変えず元の文に戻る', (t) => {
  const words = ['', 'a', 'b'];
  const all = (n) => (n ? all(n - 1).flatMap((rows) => words.map((w) => [...rows, w])) : [[]]);
  const filled = (rows) => rows.some(Boolean);
  const steps = (rows) => {
    const made = [];
    for (let i = 0; i <= rows.length; i++) {
      for (const row of ['', 'a', 'x']) made.push(rows.toSpliced(i, 0, row));
      if (i === rows.length) continue;
      made.push(rows.toSpliced(i, 1), rows.toSpliced(i, 1, 'x'));
      if (i + 1 < rows.length) made.push(rows.toSpliced(i, 2, rows[i + 1], rows[i]));
    }
    return [...new Set(made.filter(filled).map((r) => r.join('\n')))].filter((r) => r !== rows.join('\n'));
  };
  let cases = 0;
  let refused = 0;
  const wrong = [];
  for (const rows of [2, 3].flatMap(all).filter(filled)) {
    const original = rows.join('\n');
    for (const one of steps(rows))
      for (const two of steps(one.split('\n')))
        for (const reverse of [false, true]) {
          cases++;
          const s = editor(original);
          s.put(one);
          const middle = s.records().length;
          s.put(two);
          let left = s.records().map((r, i) => [r, i < middle]);
          if (reverse) left.reverse();
          for (let moved = true; left.length && moved;) {
            const rest = left.filter(([r]) => {
              const plan = s.back(r);
              if (!plan.possible) refused++;
              return !plan.possible;
            });
            moved = rest.length < left.length;
            left = rest;
            // 後の修正だけを戻し終えた時点では、先の修正だけの文に戻る。
            if (left.length === middle && left.every(([, first]) => first) && s.now() !== one) wrong.push([original, one, two]);
          }
          if (left.length || s.now() !== original) wrong.push([original, one, two, s.now()]);
        }
  }
  t.diagnostic('総当たり 続けて直して戻す ' + cases + '件、順番を待たせた回数 ' + refused);
  assert.deepEqual(wrong.slice(0, 3), []);
});
