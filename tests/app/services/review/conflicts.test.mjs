import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkText } from '../../../../app/integrations/claude.mjs';
import { apply, draft, proposeAnswer, readAnswer } from '../../../../app/services/review/conflicts.mjs';

const content = '10個以上は20%引き。\n3個以上は送料無料。';
const material = () => ({
  scope: new Map([['F1', new Set(['T1'])], ['F2', new Set(['T1', 'T2'])]]),
  targets: new Map([
    ['request', { id: 'T1', content }],
    ['spec:S', { id: 'T2', content: '10個以上は10%引き。' }],
  ]),
});
const edit = (more = {}) => ({
  conflicts: ['F1'], target: 'T1', before: '20%引き', after: '10%引き', reason: '仕様に合わせる', ...more,
});
const read = (value) =>
  readAnswer(typeof value === 'string' ? value : JSON.stringify(value), material(), checkText);

test('AI の回答は形式・範囲・箇所・機密の違反ごとに理由を分けて拒否する', () => {
  const one = (more) => ({ edits: [edit(more)], unresolved: [] });
  for (const [value, message] of [
    ['{', /形式/],
    ['{"edits":[],"edits":[],"unresolved":[]}', /形式/],
    [{ edits: [], unresolved: [], extra: 1 }, /形式/],
    [one({ reason: '' }), /形式/],
    [one({ after: ' ' }), /形式/],
    [one({ conflicts: [] }), /形式/],
    [one({ conflicts: ['F1', 'F1'] }), /形式/],
    [{ edits: Array(21).fill(edit()), unresolved: [] }, /形式/],
    [{ edits: [], unresolved: [{ conflict: 'F9', reason: 'x' }] }, /形式/],
    [{ edits: [edit()], unresolved: [{ conflict: 'F1', reason: 'x' }] }, /形式/],
    [one({ target: 'T2' }), /範囲の外/],
    [one({ target: 'T9' }), /範囲の外/],
    [one({ conflicts: ['F1', 'F9'] }), /範囲の外/],
    [one({ before: '本文にない文' }), /特定できない/],
    [one({ before: '個以上は' }), /特定できない/],
    [one({ after: '20%引き' }), /特定できない/],
    [one({ after: 'password=hidden' }), /秘密情報/],
  ])
    assert.throws(() => read(value), message);
  const { edits, unresolved } = read(one());
  assert.equal(edits[0].start, content.indexOf('20%引き'));
  assert.deepEqual(unresolved.map((u) => u.conflict), ['F2']);
});

function sample() {
  const row = { resultId: 'R', taskId: 'T', request: content, snapshot: { evidence: [] } };
  return { project: {}, row };
}
const change = (before, after) => ({
  conflicts: ['F1'], target: 'request', start: content.indexOf(before), before, after, reason: '理由',
});

test('重なる変更と件数の超過は案にせず、順不同の部分反映でも残りの位置を保つ', () => {
  const { project, row } = sample();
  const make = (edits) => proposeAnswer(project, row, [], { edits, unresolved: [] }, 'Claude');
  assert.throws(() => make([change('20%引き', 'a'), change('0%引き', 'b')]), /重なって/);
  assert.throws(() => make(Array.from({ length: 21 }, (_, i) => change('20%', 'a' + i))), /20件/);
  const first = make([change('3個', '5個'), change('20%引き', '10パーセント引き')]);
  const { id } = first;
  const all = first.edits.map((e) => e.id);
  const body = (edits, id) => ({ proposalId: id, edits, approved: true });
  const fix = apply(project, row, body([all[1]], id));
  assert.match(fix.request, /10パーセント引き。\n3個/);
  assert.throws(() => apply(project, row, body([all[0]], id)), /反映済み/);
  apply(project, row, body([all[0]], fix.proposal.id));
  assert.match(fix.request, /10パーセント引き。\n5個/);
  assert.equal(fix.proposal, undefined);
});

test('複数の理由の記録は選んだ順に依頼文へ加える', () => {
  const { project, row } = sample();
  const option = { value: 'dismiss', label: '矛盾ではない' };
  const findings = ['F1', 'F2'].map((id) => ({ id, part: id, options: [option], slots: [] }));
  const items = Object.fromEntries(findings.map(({ id }) => [id, { option: 'dismiss', note: id + 'の理由', slots: {} }]));
  project.conflictFixes = { R: { taskId: 'T', items, applied: [] } };
  const proposal = draft(project, row, findings, ['F1', 'F2']);
  const fix = apply(project, row, { proposalId: proposal.id, edits: proposal.edits.map((e) => e.id), approved: true });
  assert.match(fix.request, /F1の理由\n.*F2の理由$/);
  assert.deepEqual(fix.applied.map((a) => a.before), ['', '']);
});
