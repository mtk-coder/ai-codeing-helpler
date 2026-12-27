import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register, search } from '../../../../app/services/knowledge/cases.mjs';

const trace = {
  searchView: (project) => project,
  createId: (prefix) => prefix + '-1',
  upsertRecord(p, r) {
    p.records.push(r);
    return r;
  },
  linkRecords(p, l) {
    p.links.push(l);
  },
};
const input = {
  category: 'review',
  sourceId: 'INSPECTION-review',
  title: ' 入力検証を忘れた ',
  cause: 'API の仕様漏れ',
  solution: '空白を拒否',
};
function fixture() {
  const inspections = ['review', 'security', 'implementation', 'test'].map((purpose) => ({
    id: 'INSPECTION-' + purpose,
    purpose,
    items: [{ status: 'fail' }],
  }));
  inspections.push({ id: 'INSPECTION-ok', purpose: 'review', items: [{ status: 'pass' }] });
  const results = [
    { id: 'SEC-found', findings: [{}] },
    { id: 'SEC-none', findings: [] },
  ];
  const runs = [
    { id: 'RUN-fail', status: 'failed' },
    { id: 'RUN-pass', status: 'passed' },
  ];
  const testCases = [
    { id: 'TEST-fail', status: 'failed', runs: [] },
    { id: 'TEST-pass', status: 'passed', runs },
    { id: 'TEST-pending', status: 'pending', runs: [] },
  ];
  const records = [...inspections, ...results, ...testCases, ...runs, { id: 'CHECKLIST-impl' }].map(
    ({ id }) => ({ id, specIds: ['SPEC-a', 'SPEC-b'] }),
  );
  for (const record of records.filter((r) => r.id.startsWith('RUN-'))) {
    Object.assign(record, { historical: true, caseId: 'TEST-pass' });
  }
  return { records, links: [], inspections, security: { results }, testCases };
}
test('指摘と失敗から仕様IDを継承し、元の記録から事例をたどれる', () => {
  for (const [category, sourceId] of [
    ['review', 'INSPECTION-review'],
    ['security', 'INSPECTION-security'],
    ['security', 'SEC-found'],
    ['test', 'TEST-fail'],
    ['test', 'RUN-fail'],
    ['test', 'INSPECTION-test'],
    ['ai', 'RUN-fail'],
    ['bug', 'SEC-found'],
  ]) {
    const project = fixture();
    const entry = register(project, { ...input, category, sourceId }, trace, () =>
      project.testCases.map((row) => ({ ...row, needsReview: false })),
    );
    assert.equal(entry.title, '入力検証を忘れた');
    assert.deepEqual(entry.specIds, ['SPEC-a', 'SPEC-b']);
    assert.deepEqual(project.links, [
      { fromId: sourceId, toId: entry.id, relation: 'derivedKnowledge' },
    ]);
    assert.match(entry.proposal, /空白を拒否/);
    assert.deepEqual(search(project, 'SPEC-b'), [entry]);
  }
});
test('出典の種別・用途・結果が違う場合はレコードもリンクも変更しない', () => {
  const project = fixture();
  const before = structuredClone(project);
  for (const [category, sourceId] of [
    ['test', 'CHECKLIST-impl'],
    ['review', 'INSPECTION-implementation'],
    ['review', 'INSPECTION-security'],
    ['review', 'INSPECTION-ok'],
    ['security', 'SEC-none'],
    ['security', 'TEST-fail'],
    ['test', 'TEST-pass'],
    ['test', 'TEST-pending'],
    ['test', 'RUN-pass'],
    ['ai', 'CHECKLIST-impl'],
    ['bug', 'RUN-pass'],
  ]) {
    assert.throws(() => register(project, { ...input, category, sourceId }, trace), /出典/);
    assert.deepEqual(project, before);
  }
});
test('空欄や不明な出典を保存しない。AIの反復ミスは手動でも登録できる', () => {
  const p = { records: [], links: [] };
  for (const override of [
    { cause: ' ' },
    { solution: 1 },
    { title: null },
    { category: 'other' },
    { sourceId: '' },
    {},
  ]) {
    assert.throws(() => register(p, { ...input, ...override }, trace));
  }
  assert.deepEqual(p.records, []);
  register(p, { ...input, category: 'ai', sourceId: '' }, trace);
  assert.equal(p.records.length, 1);
  assert.deepEqual(p.links, []);
});
test('日本語の部分一致、表記ゆれ、類似度順、新着順と該当なし', () => {
  const p = { records: [], links: [] };
  const a = register(p, { ...input, category: 'bug', sourceId: '' }, trace);
  const b = { ...a, id: 'B', title: '入力を検証', cause: '未実装', solution: '必須化' };
  p.records.push(b);
  assert.deepEqual(search(p, ''), [b, a]);
  assert.deepEqual(search(p, '入力検証'), [a, b]);
  assert.deepEqual(search(p, 'ａｐｉ 空白'), [a]);
  assert.deepEqual(search(p, '入力検証を追加'), [a]);
  assert.deepEqual(search(p, '認証エラー'), []);
});
