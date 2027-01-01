import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkText } from '../../../../app/integrations/claude.mjs';
import { plain } from '../../../../app/services/review/conflict-text.mjs';
import { lineVersion, tableVersion } from '../../../../app/services/consistency/chat-evidence.mjs';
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
  assert.throws(() => make(Array.from({ length: 21 }, (_, i) => change('20%', 'a' + i))), /21か所.*20か所まで/);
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

// 資料の種類ごとに、本文の置き場所と行の指定を変えて、手入力から反映までを通す。
const kinds = {
  spec: { at: (p) => [p.documents[0], 'content'], key: 'spec:S' },
  design: { at: (p) => [p.documents[0], 'content'], key: 'design:S' },
  rule: { at: (p) => [p.aiRules.rules[0], 'text'], key: 'rule:S' },
  viewpoint: { at: (p) => [p.checklists[0].items[0], 'text'], key: 'item:S:I' },
};
function registered(kind, raw) {
  const source = { id: 'S', title: '資料', content: raw, text: raw };
  const table = { id: 'S', title: '表', items: [{ id: 'I', text: raw }, { id: 'J', text: 'ほかの観点' }] };
  const project = { documents: [source], aiRules: { rules: [source] }, checklists: [table] };
  const version = kind === 'viewpoint' ? tableVersion(table) : lineVersion(source, raw);
  const evidence = [{ kind, sourceId: 'S', version, ...(kind === 'viewpoint' ? { itemId: 'I' } : {}) }];
  return { project, row: { resultId: 'R', taskId: 'T', request: '依頼', snapshot: { evidence } } };
}
function typed(project, row, key, line, before, text) {
  const slot = { id: 'x', target: key, line, before };
  const finding = { id: 'F1', part: '割引', sides: [], options: [{ value: key, label: '直す' }], slots: [slot] };
  const item = { option: key, note: '', selected: true, slots: { x: { text, base: before } } };
  project.conflictFixes = { R: { taskId: 'T', items: { F1: item }, applied: [] } };
  return draft(project, row, [finding], ['F1']);
}

test('どの資料でも、反映した文は入力した行だけが変わり、ほかの行と改行は変わらない', (t) => {
  let cases = 0;
  const inputs = ['x', 'x\ny', '\nx', 'x\n', 'a', 'x\n\ny'];
  for (const [kind, { at, key }] of Object.entries(kinds))
    for (const rows of [['a'], ['a', '', 'a'], ['', 'a', 'b', ''], ['a', 'a', 'b'], ['a', 'b', '', '']])
      for (const endings of [['\n'], ['\r\n'], ['\n', '\r\n']])
        for (const input of inputs) {
          const ending = (i) => endings[i % endings.length];
          const raw = rows.map((row, i) => (i ? ending(i - 1) : '') + row).join('');
          // 観点は全文、ほかの資料は1行を直す。
          const whole = kind === 'viewpoint';
          const plainText = rows.join('\n').trim();
          for (const [i, row] of whole ? [[0, plainText]] : rows.entries()) {
            if (!row || input === row) continue;
            cases++;
            const { project, row: result } = registered(kind, raw);
            const { id, edits } = typed(project, result, key, i + 1, row, input);
            const save = (found, text) => {
              const [owner, name] = at(project);
              owner[name] = text;
            };
            apply(project, result, { proposalId: id, edits: edits.map((e) => e.id), approved: true }, save);
            const [owner, name] = at(project);
            const style = i < rows.length - 1 ? ending(i) : ending(i - 1);
            const expected = whole
              ? input.trim()
              : rows
                  .map((r, k) => (k ? ending(k - 1) : '') + (k === i ? input.replaceAll('\n', rows.length > 1 ? style : '\n') : r))
                  .join('');
            assert.equal(whole ? plain(owner[name]) : owner[name], expected);
          }
        }
  t.diagnostic('総当たり 資料4種の反映 ' + cases + '件');
});

test('変更前の文が示した位置になければ、理由を示して何も保存しない', () => {
  for (const [kind, { key }] of Object.entries(kinds)) {
    const { project, row } = registered(kind, 'a');
    const proposal = typed(project, row, key, 1, 'a', 'x');
    proposal.edits[0].before = 'b';
    const body = { proposalId: proposal.id, edits: [proposal.edits[0].id], approved: true };
    assert.throws(() => apply(project, row, body, () => assert.fail('保存した')), /示した位置にありません/);
  }
});

test('保存された文が、反映した文と少しでも違えば止める', () => {
  for (const [kind, { key, at }] of Object.entries(kinds)) {
    const { project, row } = registered(kind, 'a');
    const proposal = typed(project, row, key, 1, 'a', 'x');
    const body = { proposalId: proposal.id, edits: [proposal.edits[0].id], approved: true };
    const save = (_, text) => {
      const [owner, name] = at(project);
      owner[name] = text + '\n';
    };
    assert.throws(() => apply(project, row, body, save), /反映した内容を確認できません/);
  }
});

test('今の文をもとにしていない入力は、反映の後も重ねずそのまま残す', () => {
  const { project, row } = sample();
  const slot = (text, base) => ({ option: 'request', note: '', selected: true, slots: { request: { text, base } } });
  // 1行目は今の文と同じでも、もとにした文が古い。
  const old = { text: content.replace('無料', '有料'), base: '前の文\n' + content };
  const items = { F1: slot(old.text, old.base), F2: slot(content + '\n追記', content) };
  project.conflictFixes = { R: { taskId: 'T', items, applied: [] } };
  const { id, edits } = proposeAnswer(project, row, [], { edits: [change('20%引き', '10%引き')], unresolved: [] }, 'Claude');
  const fix = apply(project, row, { proposalId: id, edits: [edits[0].id], approved: true });
  const now = content.replace('20%引き', '10%引き');
  assert.deepEqual(fix.items.F1.slots.request, old);
  assert.deepEqual(fix.items.F2.slots.request, { text: now + '\n追記', base: now });
});
