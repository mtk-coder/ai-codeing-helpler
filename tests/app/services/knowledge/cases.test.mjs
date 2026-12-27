import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register, search } from '../../../../app/services/knowledge/cases.mjs';

const trace = {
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
  sourceId: 'R',
  title: ' 入力検証を忘れた ',
  cause: 'API の仕様漏れ',
  solution: '空白を拒否',
};
test('指摘と失敗から仕様IDを継承し、元の記録から事例をたどれる', () => {
  for (const category of ['review', 'security', 'test', 'ai', 'bug']) {
    const project = { records: [{ id: 'R', specIds: ['SPEC-a', 'SPEC-b'] }], links: [] };
    const entry = register(project, { ...input, category }, trace);
    assert.equal(entry.title, '入力検証を忘れた');
    assert.deepEqual(entry.specIds, ['SPEC-a', 'SPEC-b']);
    assert.deepEqual(project.links, [
      { fromId: 'R', toId: entry.id, relation: 'derivedKnowledge' },
    ]);
    assert.match(entry.proposal, /空白を拒否/);
    assert.deepEqual(search(project, 'SPEC-b'), [entry]);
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
