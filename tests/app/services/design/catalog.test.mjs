import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editDocument, createPlan } from '../../../../app/services/design/catalog.mjs';

function fixture() {
  let seq = 0;
  const project = { records: [], links: [] };
  const trace = {
    createId: (prefix) => prefix + '-' + ++seq,
    upsertRecord(p, r) {
      p.records = [...p.records.filter((x) => x.id !== r.id), r];
    },
    linkRecords(p, l) {
      if (!p.links.some((x) => x.fromId === l.fromId && x.toId === l.toId)) p.links.push(l);
    },
    removeRecord(p, id) {
      p.records = p.records.filter((x) => x.id !== id);
      p.links = p.links.filter((x) => x.fromId !== id && x.toId !== id);
    },
  };
  const edit = (input) => editDocument(project, input, trace);
  const add = (type, sourceIds) =>
    edit({ action: 'create', type, title: type, content: '本文', sourceIds });
  const plan = (sourceIds, steps) =>
    createPlan(project, { title: '実装', sourceIds, steps }, trace);
  return { project, edit, add, plan };
}

test('5種の資料を作成、参照、更新、削除し、編集時はIDと本文の空白を保持する', () => {
  const { project, edit, add } = fixture();
  const spec = add('SPEC');
  const design = add('DESIGN', [spec.id]);
  const docs = [spec, design, ...['FLOW', 'SEQ', 'CLASS'].map((t) => add(t, [design.id]))];
  assert.deepEqual(project.documents, docs);
  assert.throws(() => edit({ action: 'delete', id: spec.id }), /参照中/);
  for (const { id } of docs.reverse()) {
    const changed = edit({ action: 'update', id, title: '変更', content: '  詳細\n' });
    assert.equal(changed.id, id);
    assert.equal(changed.content, '  詳細\n');
    assert.equal(project.records.find((r) => r.id === id).title, '変更');
    edit({ action: 'delete', id });
  }
  assert.deepEqual(project, { documents: [], records: [], links: [] });
  assert.notEqual(add('SPEC').id, spec.id);
});

test('出典を変更して古い関連を外し、複数の仕様を計画と工程に引き継ぐ', () => {
  const { project, edit, add, plan } = fixture();
  const a = add('SPEC'),
    b = add('SPEC');
  const design = add('DESIGN', [a.id]);
  edit({ action: 'update', id: design.id, sourceIds: [b.id] });
  assert.equal(project.links[0].fromId, b.id);
  const flow = add('FLOW', [design.id, a.id]);
  const result = plan([flow.id, a.id], [{ title: '検証' }, { title: '保存', dependsOn: [1] }]);
  assert.deepEqual(result.specIds, [b.id, a.id]);
  assert.deepEqual(result.steps[1].dependsOn, [result.steps[0].id]);
  assert.deepEqual(project.records.at(-1).specIds, result.specIds);
  assert.throws(() => edit({ action: 'update', id: design.id, sourceIds: [] }), /参照中/);
});

test('仕様未関連の資料を含む計画は登録せず、仕様を関連付けてから確定できる', () => {
  const { project, edit, add, plan } = fixture();
  const spec = add('SPEC');
  const design = add('DESIGN');
  const steps = [{ title: '保存' }];
  const before = structuredClone(project);
  assert.throws(() => plan([design.id], steps), /仕様/);
  assert.throws(() => plan([spec.id, design.id], steps), /仕様/);
  assert.deepEqual(project, before);
  edit({ action: 'update', id: design.id, sourceIds: [spec.id] });
  assert.deepEqual(plan([design.id], steps).specIds, [spec.id]);
  assert.deepEqual(project.records.at(-1).specIds, [spec.id]);
});

test('種別違い、未知の出典、空欄、自己依存、重複、後続工程への依存は登録しない', () => {
  const { project, edit, add, plan } = fixture();
  const spec = add('SPEC');
  assert.throws(() => add('FLOW'), /元の資料/);
  assert.throws(() => add('CLASS', ['unknown']), /出典/);
  assert.throws(() => add('SPEC', [spec.id]), /出典/);
  assert.throws(() => edit({ action: 'update', id: spec.id, content: ' ' }), /content/);
  assert.throws(() => edit({ action: 'update', id: spec.id, type: 'DESIGN' }), /種別/);
  assert.throws(() => plan([spec.id], []), /工程/);
  for (const dependsOn of [[2], [3], [0], [1, 1], ['1'], null]) {
    assert.throws(
      () => plan([spec.id], [{ title: 'A' }, { title: 'B', dependsOn }, { title: 'C' }]),
      /依存|重複/,
    );
  }
  assert.equal(project.records.length, 1);
  assert.equal(project.plans, undefined);
});
