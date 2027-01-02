import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { reply } from '../../helpers/ai-provider.mjs';
import { code, conflictProject, conflicted, request, resolved, spec } from '../../helpers/conflicts.mjs';
import { handle } from '../../../app/server/conflicts.mjs';
import { attachments } from '../../../app/server/attachments.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import { settings } from '../../../app/services/review/tools.mjs';
import { catchUp, eraseVersion, inspectVersions } from '../../../app/storage/versions.mjs';

// 照合には Git の起動が多く要る。照合済みの案件を1回だけ作り、各試験の前に元へ戻す。
// 後片づけをファイル全体の終了時に行うため、フックの中では作らない。
const base = await conflictProject({ after });
const empty = structuredClone(readProjects(base.c));
const { comparisonId: compared } = await base.compare();
const saved = { empty, compared: structuredClone(readProjects(base.c)) };

async function start(t, answer) {
  const { c, compare } = base;
  writeFileSync(base.file, code);
  updateProjects(c, (db) => {
    Object.assign(db, structuredClone(answer === undefined ? saved.compared : saved.empty));
  });
  const ids = { projectId: 'PROJECT-a', taskId: 'TASK-a' };
  const session = {};
  const view = () =>
    handle({ c, method: 'GET', url: new URL('http://localhost/api/conflicts?' + new URLSearchParams(ids)) });
  let current = answer === undefined ? compared : undefined;
  const post = (body, path = '', respond) =>
    handle(
      {
        c,
        session,
        method: 'POST',
        url: new URL('http://localhost/api/conflicts' + path),
        body: { ...ids, comparisonId: current, ...body },
      },
      respond && { request: respond },
    );
  const again = async (value, text) => {
    const result = await compare(value, text);
    if (result.status === 'compared') current = result.comparisonId;
    return result;
  };
  if (answer) await again(answer);
  const project = () => readProjects(c).projects[0];
  const disable = (...disabled) =>
    updateProjects(c, (db) => settings(db, { ...settings(db), disabled }));
  const calls = [];
  // 確認と送信を1回ずつ行い、模擬AIの回答を返す。
  async function ask(conflicts, value, { between } = {}) {
    const body = { conflicts, provider: 'Claude' };
    const preview = await post({ ...body, action: 'preview' }, '/propose');
    await between?.();
    return post(
      {
        ...body,
        action: 'send',
        approved: true,
        confirmation: preview.confirmation,
        ...(preview.cautions ? { acknowledged: true } : {}),
      },
      '/propose',
      async (_, options) => {
        calls.push(JSON.parse(options.body));
        return value instanceof Response ? value : reply(value);
      },
    );
  }
  const items = (values) => post({ action: 'save', items: values });
  // 影響するタスクを確かめてから、画面と同じ順で承認する。
  async function apply(edits, more = {}) {
    const { proposal } = await view();
    const body = { proposalId: proposal.id, edits, ...more };
    const { digest } = await post({ action: 'check', ...body });
    return post({ action: 'apply', impact: digest, approved: true, ...body });
  }
  const applyAll = async () => apply((await view()).proposal.edits.map((e) => e.id));
  async function fix(id, value) {
    await post({ action: 'draft', conflicts: [id], items: { [id]: value } });
    return applyAll();
  }
  async function undo(recordId, more = {}) {
    const plan = await post({ action: 'undoCheck', recordId });
    return post({
      action: 'undo', recordId, version: plan.version, impact: plan.impact?.digest, approved: true, ...more,
    });
  }
  return { ...base, view, post, again, project, disable, ask, items, calls, apply, applyAll, fix, undo };
}
// base は直す前の文。省くと、依頼文を直したものとして扱う。
const item = (option, note = '', slots = {}, base = request) => ({
  option,
  note,
  selected: true,
  slots: Object.fromEntries(
    Object.entries(slots).map(([key, text]) => [key, { text, base: key === 'request' ? base : base === request ? specLine : base }]),
  ),
});
const specLine = '10個以上の注文は10%引きにする。';
const edit = (more = {}) => ({
  conflicts: ['F1'],
  target: 'T1',
  before: '20%引き',
  after: '10%引き',
  reason: '仕様書の割引率に合わせる',
  ...more,
});

test('照合前・矛盾なしでは空の一覧を返し、矛盾は両方の箇所・引用・理由を示す', async (t) => {
  const s = await start(t, null);
  assert.deepEqual((await s.view()).findings, []);
  await s.again(resolved, '別の依頼');
  const none = await s.view();
  assert.deepEqual([none.status, none.findings], ['clear', []]);
  await s.again(conflicted);
  const { findings, conditions } = await s.view();
  assert.equal(findings.length, 3);
  const [discount, , rounding] = findings;
  assert.equal(discount.reason, conflicted.findings[0].reason);
  assert.equal(discount.located, true);
  assert.deepEqual(
    discount.sides.map(({ label, name, heading, line, quote, state }) => [label, name, heading, line, quote, state]),
    [
      ['チャットの指示', '今回の依頼文', undefined, 2, '10個以上の注文は20%引きにします。', 'current'],
      ['コード', 'price.js', undefined, 2, '  return count * unit * 0.8;', 'current'],
      ['仕様書', '料金仕様書', '割引', 4, '10個以上の注文は10%引きにする。', 'current'],
      ['観点表', '料金の観点表 / 項目1', undefined, 1, '割引率が10%であること', 'current'],
    ],
  );
  // 原文にない引用は位置も本文も示さない。
  assert.equal(rounding.located, false);
  assert.deepEqual([rounding.sides[0].state, rounding.sides[0].quote], ['unknown', undefined]);
  assert.deepEqual(
    discount.options.map((o) => o.value),
    ['request', 'spec:SPEC-a', 'item:CHECKLIST-a:ITEM-a', 'code', 'free', 'dismiss'],
  );
  assert.ok(discount.options.every((o) => o.changes && !o.disabled));
  assert.deepEqual(conditions.targetPaths, ['price.js']);
});

test('以前の形式の照合結果では、依頼文の箇所を推測せず再照合を案内する', async (t) => {
  const s = await start(t, {
    ...conflicted,
    findings: conflicted.findings.map(({ reason, quotes, ...f }) => (reason && quotes ? f : f)),
  });
  updateProjects(s.c, (db) => {
    const row = db.projects[0].aiResults.at(-1);
    delete row.request;
    delete row.places;
  });
  const [first] = (await s.view()).findings;
  assert.equal(first.reason, undefined);
  assert.ok(first.sides.every((side) => side.kind !== 'request'));
  assert.match(first.options.find((o) => o.value === 'request').disabled, /再照合/);
  await s.items({ F1: item('request') });
  await assert.rejects(s.post({ action: 'draft', conflicts: ['F1'] }), /再照合/);
});

test('選択と入力を保存し、手入力の案は承認した分だけ反映して前の版と記録を残す', async (t) => {
  const s = await start(t);
  const before = s.project();
  const [first, second] = (await s.view()).findings;
  const slot = (f, target) => f.slots.find((x) => x.target === target).id;
  const items = {
    F1: item('spec:SPEC-a', '指示が正しい', {
      [slot(first, 'spec:SPEC-a')]: '10個以上の注文は20%引きにする。',
    }),
    F2: item('request', '', {
      [slot(second, 'request')]: request.replace('3,000円', '5,000円'),
    }),
    F3: item('dismiss', '端数の扱いは今回変えない'),
  };
  await s.items(items);
  assert.deepEqual((await s.view()).findings[0].item, items.F1);
  // 作成だけでは何も変わらない。
  await s.post({ action: 'draft', conflicts: ['F1', 'F2', 'F3'] });
  const { proposal } = await s.view();
  assert.deepEqual(s.project().documents, before.documents);
  assert.deepEqual(
    proposal.edits.map((e) => [e.conflicts[0], e.label, e.line, e.current]),
    [
      ['F1', '仕様書', 4, true],
      ['F2', 'チャットの指示', 3, true],
      ['F3', 'チャットの指示', 4, true],
    ],
  );
  const apply = (edits, more = {}) => s.apply(edits, { proposalId: proposal.id, ...more });
  await assert.rejects(apply([proposal.edits[0].id], { approved: false }), /承認/);
  await assert.rejects(apply([]), /チェック/);
  await apply([proposal.edits[0].id]);
  // 二重押しでは2回反映しない。
  await assert.rejects(apply([proposal.edits[0].id]), /反映済み/);
  const project = s.project();
  assert.equal(project.documents[0].content, spec.replace('10%引き', '20%引き'));
  assert.equal(project.specRevisions['SPEC-a'].content, spec);
  assert.deepEqual(
    project.draftUndos['SPEC-a'].changes.map((c) => c.before),
    ['10個以上の注文は10%引きにする。'],
  );
  const after = await s.view();
  assert.equal(after.request, request);
  assert.deepEqual(after.findings.map((f) => f.applied), [true, false, false]);
  assert.equal(after.proposal.edits.length, 2);
  await s.applyAll();
  const done = await s.view();
  assert.equal(done.proposal, null);
  assert.match(done.request, /5,000円以上で無料にします。\n矛盾ではないと確認した点（端数）\s理由\s端数の扱いは今回変えない$/);
  assert.equal(done.applied, 3);
  await s.again(resolved, done.request);
  assert.deepEqual((await s.view()).previous.rows.map((r) => r.state), ['gone', 'gone', 'gone']);
});

test('観点表・規約・設計書とコードへの指示も同じ承認で反映する', async (t) => {
  const s = await start(t, {
    ...conflicted,
    findings: [{ ...conflicted.findings[0], evidenceIds: ['E4', 'E5', 'E7'] }],
  });
  for (const [option, text, check, base] of [
    ['item:CHECKLIST-a:ITEM-a', '割引率が20%であること', (p) => p.checklists[0].items[0].text, '割引率が10%であること'],
    ['rule:RULE-a', '読みやすくする', (p) => p.aiRules.rules[0].text, '短くする'],
    ['design:DESIGN-a', '割引は 20% で計算する。', (p) => p.documents[1].content.split('\n')[1], '割引は price.js で計算する。'],
  ]) {
    const [found] = (await s.view()).findings;
    const slot = found.slots.find((x) => x.target === option);
    await s.fix('F1', item(option, '', { [slot.id]: text }, base));
    assert.equal(check(s.project()), text);
  }
  assert.equal(s.project().checklists[0].items.length, 2);
  assert.equal(s.project().aiRules.rules[0].revision, 1);
  assert.deepEqual(s.project().conflictFixes[(await s.view()).comparisonId].applied.map((a) => a.before), [
    '割引率が10%であること',
    '短くする',
    '割引は price.js で計算する。',
  ]);
  await s.post({ action: 'draft', conflicts: ['F1'], items: { F1: item('code', '0.9 を掛ける') } });
  assert.match((await s.view()).proposal.edits[0].after, /コードを直す（割引率）\s0\.9 を掛ける/);
});

test('AI には選んだ矛盾の対象だけを確認後に渡し、案は承認まで反映しない', async (t) => {
  const s = await start(t);
  await s.items({ F1: item('request', '仕様書に合わせる'), F2: item('free', '仕様書を正とする') });
  await s.ask(['F1', 'F2'], {
    edits: [edit(), edit({ conflicts: ['F2'], before: '3,000円', after: '5,000円' })],
    unresolved: [],
  });
  const sent = JSON.parse(s.calls[0].messages[0].content);
  assert.deepEqual(sent.conflicts.map((c) => c.targets), [['T1'], ['T1', 'T2']]);
  assert.doesNotMatch(s.calls[0].messages[0].content, /SPEC-a|ITEM-|CHECKLIST|PROJECT|TASK-|synthetic/);
  const { proposal, request: unchanged } = await s.view();
  assert.equal(unchanged, request);
  assert.deepEqual([proposal.origin, proposal.edits.map((e) => e.line)], ['ai', [2, 3]]);
  // 後ろの変更を先に反映しても、残した変更の位置を保つ。
  await s.apply([proposal.edits[0].id]);
  const rest = (await s.view()).proposal;
  assert.deepEqual(rest.edits.map((e) => [e.before, e.current]), [['3,000円', true]]);
  await s.applyAll();
  assert.equal((await s.view()).request, request.replace('20%', '10%').replace('3,000', '5,000'));
});

test('AI の失敗・不正な形式・範囲外は理由を分けて拒否し、選択と入力を残す', async (t) => {
  const s = await start(t);
  await s.items({ F1: item('request', '仕様書に合わせる'), F2: item('spec:SPEC-a') });
  const wrong = [
    [new Response('', { status: 529 }), /混雑/],
    [{ edits: 'x', unresolved: [] }, /形式/],
    [{ edits: [edit({ target: 'T2' })], unresolved: [] }, /範囲の外/],
  ];
  for (const [answer, message] of wrong) await assert.rejects(s.ask(['F1', 'F2'], answer), message);
  const view = await s.view();
  assert.equal(view.proposal, null);
  assert.equal(view.findings[0].item.note, '仕様書に合わせる');
  assert.equal(view.request, request);
  // 触れなかった矛盾は、直ったと見せずに理由を残す。
  await s.ask(['F1', 'F2'], { edits: [edit()], unresolved: [] });
  assert.deepEqual((await s.view()).proposal.unresolved.map((u) => u.conflict), ['F2']);
});

test('Tool がオフなら AI の作成だけを止め、手入力での修正は使える', async (t) => {
  const s = await start(t);
  await s.items({ F1: item('request', '仕様書に合わせる') });
  s.disable('propose_conflict_fix');
  assert.equal((await s.view()).enabled, false);
  await assert.rejects(s.ask(['F1'], {}), /propose_conflict_fix がオフ/);
  assert.equal(s.calls.length, 0);
  const [found] = (await s.view()).findings;
  await s.post({
    action: 'draft',
    conflicts: ['F1'],
    items: { F1: item('request', '', { [found.slots[0].id]: '直した依頼' }) },
  });
  assert.equal((await s.view()).proposal.edits.length, 1);
});

test('資料の参照がオフなら、その資料を AI に渡さない', async (t) => {
  const s = await start(t);
  await s.items({ F1: item('spec:SPEC-a') });
  s.disable('search_spec');
  await assert.rejects(s.ask(['F1'], {}), /search_spec がオフ/);
  assert.equal(s.calls.length, 0);
});

test('照合後・確認後・案の作成後に対象が変われば、古い箇所に反映しない', async (t) => {
  const s = await start(t);
  const change = (text) =>
    updateProjects(s.c, (db) => {
      db.projects[0].documents[0].content = text;
    });
  await s.items({ F1: item('spec:SPEC-a', '指示に合わせる') });
  const answer = { edits: [edit({ before: '10%引き', after: '20%引き' })], unresolved: [] };
  await assert.rejects(s.ask(['F1'], answer, { between: () => change('別の本文') }), /変わりました/);
  assert.equal(s.calls.length, 0);
  const changed = (await s.view()).findings[0];
  assert.equal(changed.sides.find((x) => x.kind === 'spec').state, 'changed');
  assert.match(changed.options[1].disabled, /再照合/);
  assert.equal(changed.located, true);
  change(spec);
  await s.ask(['F1'], answer);
  change(spec + '\n追記');
  const { proposal } = await s.view();
  assert.equal(proposal.edits[0].current, false);
  await assert.rejects(
    s.apply([proposal.edits[0].id]),
    /対象の内容が変わりました/,
  );
  assert.equal(s.project().documents[0].content, spec + '\n追記');
  // コードが変わったときも、古い行番号を示さない。
  writeFileSync(s.file, 'changed\n');
  const side = (await s.view()).findings[0].sides.find((x) => x.kind === 'code');
  assert.deepEqual([side.state, side.line], ['missing', undefined]);
});

test('新しい照合・別の案件では前の結果を反映せず、失敗した照合は前の結果を残す', async (t) => {
  const s = await start(t);
  const { comparisonId } = await s.view();
  await s.again(new Response('', { status: 400 }), '送信できない依頼');
  const kept = await s.view();
  assert.deepEqual([kept.comparisonId, kept.unfinished], [comparisonId, true]);
  await s.again(conflicted, request + '\n追記');
  await assert.rejects(s.post({ action: 'save', comparisonId, items: {} }), /新しい照合結果/);
  updateProjects(s.c, (db) => {
    db.activeProjectId = 'PROJECT-b';
  });
  await assert.rejects(s.view(), /作業中のプロジェクト/);
  await assert.rejects(s.items({}), /作業中のプロジェクト/);
});

test('原本がある資料では、原本を書き換えないことと代わりの方法を示す', async (t) => {
  const s = await start(t);
  const query = new URLSearchParams({
    projectId: 'PROJECT-a', kind: 'spec', ownerId: 'SPEC-a', action: 'upload', name: '料金.md',
  });
  await attachments(s.c, new URL('http://localhost/?' + query), Buffer.from('原本'));
  const option = (await s.view()).findings[0].options.find((o) => o.value === 'spec:SPEC-a');
  assert.match(option.original, /料金\.md.*書き換えできません.*登録し直して/);
});

test('選択・理由・直した文が足りないときと、長すぎる入力は受け付けない', async (t) => {
  const s = await start(t);
  const draft = (value, ids = ['F1']) =>
    s.post({ action: 'draft', conflicts: ids, items: { F1: value } });
  await assert.rejects(draft(item('')), /直し方を選んで/);
  await assert.rejects(draft(item('dismiss')), /理由を入力/);
  await assert.rejects(draft(item('free')), /直し方を入力/);
  await assert.rejects(draft(item('request')), /直した後の文/);
  await assert.rejects(draft(item('unknown')), /選択肢/);
  await assert.rejects(draft(item('code', 'x'.repeat(4001))), /長すぎ/);
  await assert.rejects(draft(item('code'), []), /矛盾を選んで/);
  await assert.rejects(draft(item('code'), ['F9']), /一覧が変わり/);
  await s.items({ F1: item('dismiss', '理由') });
  await assert.rejects(s.ask(['F1'], {}), /AI を使わず/);
});

const specSlot = 'spec:SPEC-a#4';

test('別の根拠で同じ矛盾が残るか、照合の条件が違うときは、消えたと言わない', async (t) => {
  const s = await start(t);
  const [first] = conflicted.findings;
  const fixed = request.replace('20%', '10%');
  await s.fix('F1', item('request', '', { request: fixed }));
  const states = async (answer, text) => {
    await s.again(answer, text);
    return (await s.view()).previous.rows;
  };
  // 規約だけを根拠に、同じ割引率の矛盾が返った場合。
  const moved = { ...conflicted, findings: [{ ...first, evidenceIds: ['E7'], quotes: [] }] };
  assert.deepEqual((await states(moved, fixed + '\n確認')).map((r) => r.state), ['remains', 'unknown', 'unknown']);
  // 無関係な依頼で「矛盾なし」になっても、直した結果とは言えない。
  // 同じ仕様書への別の指摘が残る間も、消えたと言い切らない。
  const rest = await states({ ...conflicted, findings: [conflicted.findings[1]] }, fixed + '\n追記');
  assert.deepEqual(rest.map((r) => r.state), ['remains', 'remains', 'remains']);
  const other = await states(resolved, '別の依頼');
  assert.deepEqual(other.map((r) => r.state), ['unknown', 'unknown', 'unknown']);
  assert.match(other[0].reason, /条件が違います（依頼文）/);
  // 同じ条件で矛盾なしのときは、反映した矛盾だけを消えたと示す。
  const same = await states(resolved, fixed);
  assert.deepEqual(same.map((r) => r.state), ['gone', 'unknown', 'unknown']);
  assert.match(same[1].reason, /反映していません/);
});

test('規約と観点表は、再照合した後も変更前の文を見て、承認して元に戻せる', async (t) => {
  const s = await start(t, {
    ...conflicted,
    findings: [{ ...conflicted.findings[0], evidenceIds: ['E5', 'E7'] }],
  });
  const original = s.project();
  await s.fix('F1', item('rule:RULE-a', '', { 'rule:RULE-a#1': '読みやすくする' }, '短くする'));
  await s.fix('F1', item('item:CHECKLIST-a:ITEM-a', '', { 'item:CHECKLIST-a:ITEM-a#1': '割引率が20%であること' }, '割引率が10%であること'));
  await s.again(resolved, request);
  const { history, applied } = await s.view();
  assert.equal(applied, 0);
  assert.deepEqual(history.map((r) => r.before).toSorted(), ['割引率が10%であること', '短くする']);
  for (const { id, before, after } of history) {
    const current = JSON.stringify(s.project());
    const plan = await s.post({ action: 'undoCheck', recordId: id });
    assert.deepEqual([plan.possible, plan.before, plan.after], [true, before, after]);
    assert.ok(plan.impact.tasks.some((x) => x.current));
    await assert.rejects(s.undo(id, { approved: false }), /承認/);
    await assert.rejects(s.undo(id, { version: 'x' }), /内容が変わりました/);
    await assert.rejects(s.undo(id, { impact: 'x' }), /影響するタスク/);
    assert.equal(JSON.stringify(s.project()), current);
    await s.undo(id);
    await assert.rejects(s.undo(id), /すでに元に戻しています/);
  }
  assert.deepEqual(s.project().checklists[0].items, original.checklists[0].items);
  assert.equal(s.project().aiRules.rules[0].text, '短くする');
  const after = await s.view();
  assert.equal(after.undone, 2);
  assert.ok(after.history.every((r) => r.undoneAt));
});

test('反映後に別の変更が入っていたら自動では戻さず、反映した直後の文に戻れば元に戻せる', async (t) => {
  const s = await start(t);
  await s.fix('F1', item('spec:SPEC-a', '', { [specSlot]: '10個以上の注文は20%引きにする。' }));
  const [record] = (await s.view()).history;
  const change = (run) =>
    updateProjects(s.c, (db) => {
      const project = db.projects[0];
      project.documents[0].content = run(project.documents[0].content);
      // 資料の画面で保存したときと同じく、古い取り消しの記録は使わない。
      delete project.draftUndos;
    });
  const fixed = s.project().documents[0].content;
  // 同じ行でも離れた行でも、反映した直後の文と1字でも違えば、どこも書き換えない。
  for (const text of [
    fixed.replace('20%引き', '30%引き'),
    fixed + '\n10個以上の注文は20%引きにする。',
    '前書き\n' + fixed,
    fixed.replace('切り捨てる', '切り上げる'),
    fixed.replace('\n\n', '\n'),
    fixed + '\n',
  ]) {
    change(() => text);
    const plan = await s.post({ action: 'undoCheck', recordId: record.id });
    assert.deepEqual([plan.possible, plan.before, plan.after], [false, specLine, '10個以上の注文は20%引きにする。']);
    assert.match(plan.reason, /自動では戻しません/);
    await assert.rejects(s.undo(record.id), /自動では戻しません/);
    assert.equal(s.project().documents[0].content, text);
  }
  change(() => fixed);
  const plan = await s.post({ action: 'undoCheck', recordId: record.id });
  assert.deepEqual([plan.possible, plan.line], [true, 4]);
  await s.undo(record.id);
  assert.equal(s.project().documents[0].content, spec);
});

test('同じ資料へ順に反映した修正は、新しい順に1件ずつ元に戻せる', async (t) => {
  const s = await start(t);
  await s.items({ F1: item('request'), F2: item('request') });
  await s.ask(['F1', 'F2'], {
    edits: [edit(), edit({ conflicts: ['F2'], before: '3,000円以上で', after: '5,000円以上なら' })],
    unresolved: [],
  });
  await s.apply([(await s.view()).proposal.edits[0].id]);
  await s.applyAll();
  const [second, first] = (await s.view()).history;
  assert.equal(first.before, '20%引き');
  await assert.rejects(s.undo(first.id), /新しい順に先に元に戻してください/);
  await s.undo(second.id);
  assert.equal((await s.view()).request, request.replace('20%引き', '10%引き'));
  await s.undo(first.id);
  const view = await s.view();
  assert.deepEqual([view.request, view.applied, view.undone], [request, 0, 2]);
});

test('依頼文を続けて手入力で直しても、先に反映した修正を戻さない', async (t) => {
  const s = await start(t);
  const one = request.replace('20%', '10%');
  const two = request.replace('3,000円', '5,000円');
  const both = one.replace('3,000円', '5,000円');
  await s.items({ F1: item('request', '', { request: one }), F2: item('request', '', { request: two }) });
  // 1件ずつ反映しても、2件の欄は反映後の文に重なる。
  await s.post({ action: 'draft', conflicts: ['F1'] });
  await s.applyAll();
  assert.deepEqual((await s.view()).findings[1].item.slots.request, { text: both, base: one });
  await s.post({ action: 'draft', conflicts: ['F2'] });
  const [only] = (await s.view()).proposal.edits;
  assert.deepEqual([only.line, only.before], [3, '送料は3,000円以上で無料にします。']);
  await s.applyAll();
  assert.equal((await s.view()).request, both);
});

test('違う行の修正は一度に反映でき、同じ行の違う修正と古い文からの入力は止める', async (t) => {
  const s = await start(t);
  const one = request.replace('20%', '10%');
  const items = (second) => ({
    F1: item('request', '', { request: one }),
    F2: item('request', '', { request: second }),
  });
  await s.items(items(request.replace('20%', '15%')));
  await assert.rejects(s.post({ action: 'draft', conflicts: ['F1', 'F2'] }), /同じ箇所に重なって/);
  // 先に片方を反映したら、もう片方は今の文を見て直すまで案にしない。
  await s.post({ action: 'draft', conflicts: ['F1'] });
  await s.applyAll();
  await assert.rejects(s.post({ action: 'draft', conflicts: ['F2'] }), /入力し直して/);
  assert.equal((await s.view()).request, one);
});

test('2つの矛盾の違う行は1回で、同じ変更は1件にまとめて反映する', async (t) => {
  const s = await start(t);
  const both = request.replace('20%', '10%').replace('3,000円', '5,000円');
  await s.items({
    F1: item('request', '', { request: request.replace('20%', '10%') }),
    F2: item('request', '', { request: both }),
  });
  await s.post({ action: 'draft', conflicts: ['F1', 'F2'] });
  const { edits } = (await s.view()).proposal;
  assert.deepEqual(edits.map((e) => e.conflicts), [['F1', 'F2'], ['F2']]);
  await s.applyAll();
  assert.equal((await s.view()).request, both);
});

test('仕様書の同じ行を続けて直すときは、再照合するまで古い文で上書きしない', async (t) => {
  const s = await start(t, {
    ...conflicted,
    findings: [0, 1].map((i) => ({ ...conflicted.findings[i], evidenceIds: ['E1'] })),
  });
  const typed = (text) => item('spec:SPEC-a', '', { [specSlot]: text });
  const fixed = '10個以上の注文は20%引きにする。';
  await s.items({ F1: typed(fixed), F2: typed('12個以上の注文は10%引きにする。') });
  await assert.rejects(s.post({ action: 'draft', conflicts: ['F1', 'F2'] }), /重なって/);
  await s.post({ action: 'draft', conflicts: ['F1'] });
  await s.applyAll();
  await assert.rejects(s.post({ action: 'draft', conflicts: ['F2'] }), /再照合/);
  assert.equal(s.project().documents[0].content, spec.replace(specLine, fixed));
});

test('増えるタスクと影響するタスクを承認の前に示し、示した後に変われば反映しない', async (t) => {
  const s = await start(t);
  await s.post({
    action: 'draft',
    conflicts: ['F1'],
    items: { F1: item('spec:SPEC-a', '', { [specSlot]: '10個以上の注文は20%引きにする。' }) },
  });
  const { proposal } = await s.view();
  const body = { proposalId: proposal.id, edits: [proposal.edits[0].id] };
  const before = JSON.stringify(s.project());
  const seen = await s.post({ action: 'check', ...body });
  assert.equal(JSON.stringify(s.project()), before);
  assert.deepEqual(seen.created, ['要確認：10個以上の注文は20%引きにする。']);
  assert.ok(seen.tasks.some((x) => x.current));
  const approve = (impact) => s.post({ action: 'apply', ...body, impact, approved: true });
  await assert.rejects(approve(undefined), /影響するタスク/);
  updateProjects(s.c, (db) => {
    db.projects[0].tasks.push({ id: 'TASK-new', title: '後から加えた作業', specIds: ['SPEC-a'] });
  });
  await assert.rejects(approve(seen.digest), /影響するタスク/);
  const again = await s.post({ action: 'check', ...body });
  assert.ok(again.tasks.some((x) => x.title === '後から加えた作業'));
  await approve(again.digest);
  const titles = s.project().tasks.map((x) => x.title);
  assert.ok(titles.includes(seen.created[0]));
  // 元に戻しても増えたタスクは残るため、戻す前に名前を示す。
  const [record] = (await s.view()).history;
  const plan = await s.post({ action: 'undoCheck', recordId: record.id });
  assert.deepEqual([plan.remaining, plan.impact.created], [seen.created, []]);
});

test('規約と観点表でも、使っているタスクを承認の前に示す', async (t) => {
  const s = await start(t, {
    ...conflicted,
    findings: [{ ...conflicted.findings[0], evidenceIds: ['E5', 'E7'] }],
  });
  updateProjects(s.c, (db) => {
    const project = db.projects[0];
    project.tasks.push(
      { id: 'TASK-rule', title: '規約を使う作業', ruleIds: ['RULE-a'], checklistIds: { implementation: null } },
      { id: 'TASK-table', title: '観点表を使う作業', checklistIds: { implementation: 'CHECKLIST-a' } },
    );
  });
  for (const [option, text, base, name, other] of [
    ['rule:RULE-a', '読みやすくする', '短くする', '規約を使う作業', '観点表を使う作業'],
    ['item:CHECKLIST-a:ITEM-a', '割引率が20%であること', '割引率が10%であること', '観点表を使う作業', '規約を使う作業'],
  ]) {
    await s.post({ action: 'draft', conflicts: ['F1'], items: { F1: item(option, '', { [option + '#1']: text }, base) } });
    const { proposal } = await s.view();
    const seen = await s.post({ action: 'check', proposalId: proposal.id, edits: [proposal.edits[0].id] });
    const titles = seen.tasks.map((x) => x.title);
    assert.deepEqual([titles.includes(name), titles.includes(other), seen.created], [true, false, []]);
  }
});

test('改行の形が混ざった資料は変えた行だけを直し、観点の前後の空白でも反映できる', async (t) => {
  const s = await start(t, null);
  const mixed = spec.replace('# 料金の仕様\n', '# 料金の仕様\r\n');
  updateProjects(s.c, (db) => {
    db.projects[0].documents[0].content = mixed;
    db.projects[0].checklists[0].items[0].text = ' 割引率が10%であること\n';
  });
  await s.again(conflicted);
  await s.fix('F1', item('spec:SPEC-a', '', { [specSlot]: '10個以上の注文は20%引きにする。' }));
  assert.equal(s.project().documents[0].content, mixed.replace('10%引き', '20%引き'));
  const key = 'item:CHECKLIST-a:ITEM-a';
  await s.fix('F1', item(key, '', { [key + '#1']: ' 割引率が20%であること ' }, '割引率が10%であること'));
  assert.equal(s.project().checklists[0].items[0].text, '割引率が20%であること');
});

test('AI の案のうち、示した箇所の外を変えるものを知らせる', async (t) => {
  const s = await start(t);
  await s.items({ F1: item('spec:SPEC-a', '指示に合わせる') });
  await s.ask(['F1'], {
    edits: [
      edit({ before: '10%引き', after: '20%引き' }),
      edit({ before: '切り捨てる', after: '切り上げる' }),
    ],
    unresolved: [],
  });
  const { edits } = (await s.view()).proposal;
  assert.deepEqual(edits.map((e) => Boolean(e.outside)), [false, true]);
});

test('機密らしい値は送信の前に拒否し、認証情報は入力として受け付けない', async (t) => {
  const s = await start(t);
  await s.items({ F1: item('request', 'password=hidden') });
  await assert.rejects(s.ask(['F1'], {}), /秘密情報/);
  assert.equal(s.calls.length, 0);
  await assert.rejects(s.items({ F1: item('request', process.env.ANTHROPIC_API_KEY) }), /認証情報/);
});

test('空行を詰めて直しても、残した行は修正案と反映後の依頼文から消えない', async (t) => {
  const s = await start(t, null);
  const [head, discount, shipping] = request.split('\n');
  const text = [head, '', discount, '', shipping].join('\n');
  await s.again(conflicted, text);
  const wanted = ['', '', discount, shipping].join('\n');
  const value = item('request', '', { request: wanted }, text);
  await s.post({ action: 'draft', conflicts: ['F1'], items: { F1: value } });
  const edits = (await s.view()).proposal.edits;
  // 承認がなければ、影響の確認がなくても承認の不足を先に伝える。
  const body = { action: 'apply', proposalId: (await s.view()).proposal.id, edits: edits.map((e) => e.id) };
  await assert.rejects(s.post({ ...body, approved: false }), /明示的な承認/);
  await s.applyAll();
  assert.equal((await s.view()).request, wanted);
  for (const { id } of (await s.view()).history) await s.undo(id);
  assert.equal((await s.view()).request, text);
});

test('仕様書を添付しただけのタスクも、照合をやり直す対象として承認の前に示す', async (t) => {
  const s = await start(t);
  updateProjects(s.c, (db) => {
    const project = db.projects[0];
    project.tasks.push({ id: 'TASK-add', title: '添付だけの作業', specIds: [], ruleIds: [] });
    const other = structuredClone(project.aiResults.at(-1));
    Object.assign(other, { resultId: 'RESULT-add', taskId: 'TASK-add', materials: { sourceIds: ['SPEC-a'], paths: [] } });
    other.snapshot.evidence = [];
    other.comparison = { status: 'clear', findings: [], candidates: [] };
    project.aiResults.unshift(other);
  });
  const value = item('spec:SPEC-a', '', { [specSlot]: '10個以上の注文は20%引きにする。' });
  await s.post({ action: 'draft', conflicts: ['F1'], items: { F1: value } });
  const { proposal } = await s.view();
  const seen = await s.post({ action: 'check', proposalId: proposal.id, edits: [proposal.edits[0].id] });
  assert.ok(seen.tasks.some((x) => x.title === '添付だけの作業'));
});

test('版の本文を消しても、反映の取り消し・矛盾の修正・照合の記録は変えない', async (t) => {
  const s = await start(t);
  const [first] = (await s.view()).findings;
  const slot = first.slots.find((x) => x.target === 'spec:SPEC-a').id;
  await s.fix('F1', item('spec:SPEC-a', '', { [slot]: '割引はしない。' }));
  const before = s.project();
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  updateProjects(s.c, (db) => {
    const [project] = db.projects;
    catchUp(sql, db);
    const row = inspectVersions(sql, db, project, 'SPEC-a').rows.at(-2);
    assert.equal(eraseVersion(sql, db, project, 'SPEC-a', row), 'erased');
  });
  const after = s.project();
  assert.equal(JSON.stringify(after.specRevisions).includes(specLine), false);
  // 画面と文書で「値が残ることがある」と案内する記録。
  for (const field of ['draftUndos', 'conflictFixes', 'aiResults']) {
    assert.ok(JSON.stringify(after[field]).includes(specLine), field);
    assert.deepEqual(after[field], before[field]);
  }
  // 矛盾の修正を元に戻すと、消した値が本文へ戻る。
  await s.undo((await s.view()).history[0].id);
  assert.ok(s.project().documents[0].content.includes(specLine));
});
