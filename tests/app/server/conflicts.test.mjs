import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { reply } from '../../helpers/ai-provider.mjs';
import { code, conflictProject, conflicted, request, resolved, spec } from '../../helpers/conflicts.mjs';
import { handle } from '../../../app/server/conflicts.mjs';
import { attachments } from '../../../app/server/attachments.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import { settings } from '../../../app/services/review/tools.mjs';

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
  return { ...base, view, post, again, project, disable, ask, items, calls };
}
const item = (option, note = '', slots = {}) => ({ option, note, selected: true, slots });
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
      ['F2', 'チャットの指示', 1, true],
      ['F3', 'チャットの指示', 4, true],
    ],
  );
  const apply = (edits, more = {}) =>
    s.post({ action: 'apply', proposalId: proposal.id, edits, approved: true, ...more });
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
  await s.post({
    action: 'apply',
    proposalId: after.proposal.id,
    edits: after.proposal.edits.map((e) => e.id),
    approved: true,
  });
  const done = await s.view();
  assert.equal(done.proposal, null);
  assert.match(done.request, /5,000円以上で無料にします。\n矛盾ではないと確認した点（端数）\s理由\s端数の扱いは今回変えない$/);
  assert.equal(done.applied.length, 3);
  // 直した後の照合で、消えた矛盾と残った矛盾を示す。
  await s.again({ ...conflicted, findings: [conflicted.findings[1]] }, done.request);
  const next = await s.view();
  // 同じ仕様書への指摘が残る間は、消えたと言い切らない。
  assert.deepEqual(next.previous.rows.map((r) => r.remains), [true, true, true]);
  await s.again(resolved, done.request + '\n確認済みです。');
  assert.deepEqual((await s.view()).previous.rows.map((r) => r.remains), [false, false, false]);
});

test('観点表・規約・設計書とコードへの指示も同じ承認で反映する', async (t) => {
  const s = await start(t, {
    ...conflicted,
    findings: [{ ...conflicted.findings[0], evidenceIds: ['E4', 'E5', 'E7'] }],
  });
  for (const [option, text, check] of [
    ['item:CHECKLIST-a:ITEM-a', '割引率が20%であること', (p) => p.checklists[0].items[0].text],
    ['rule:RULE-a', '読みやすくする', (p) => p.aiRules.rules[0].text],
    ['design:DESIGN-a', '割引は 20% で計算する。', (p) => p.documents[1].content.split('\n')[1]],
  ]) {
    const [found] = (await s.view()).findings;
    const slot = found.slots.find((x) => x.target === option);
    await s.post({
      action: 'draft',
      conflicts: ['F1'],
      items: { F1: item(option, '', { [slot.id]: text }) },
    });
    const { proposal } = await s.view();
    await s.post({ action: 'apply', proposalId: proposal.id, edits: [proposal.edits[0].id], approved: true });
    assert.equal(check(s.project()), text);
  }
  assert.equal(s.project().checklists[0].items.length, 2);
  assert.equal(s.project().aiRules.rules[0].revision, 1);
  assert.deepEqual((await s.view()).applied.map((a) => a.before), [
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
  await s.post({ action: 'apply', proposalId: proposal.id, edits: [proposal.edits[0].id], approved: true });
  const rest = (await s.view()).proposal;
  assert.deepEqual(rest.edits.map((e) => [e.before, e.current]), [['3,000円', true]]);
  await s.post({ action: 'apply', proposalId: rest.id, edits: [rest.edits[0].id], approved: true });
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
    s.post({ action: 'apply', proposalId: proposal.id, edits: [proposal.edits[0].id], approved: true }),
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
