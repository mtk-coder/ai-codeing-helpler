import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyInspection, overview } from '../../../../app/services/inspection/checklists.mjs';

let n = 0;
const trace = {
  createId: (prefix) => prefix + '-' + ++n,
  upsertRecord: (p, r) => {
    p.records = p.records.filter((x) => x.id !== r.id).concat(r);
  },
  linkRecords: (p, l) => p.links.push(l),
};
for (const purpose of ['implementation', 'review', 'security', 'test']) {
  test(purpose + ' の表管理、選択、判定、再確認', () => {
    const target = { id: 'CHANGE-A', title: '保存', specIds: ['SPEC-A', 'SPEC-B'], hash: 'v1' };
    const p = { records: [target], links: [] };
    const apply = (input) => applyInspection(p, input, trace);
    const create = {
      action: 'create',
      title: '入力',
      purpose,
      items: [{ text: '必須' }, { text: '文字数' }],
    };
    assert.throws(() => apply({ ...create, purpose: 'other' }), /用途/);
    assert.throws(() => apply({ ...create, items: [] }), /項目/);
    const { id: checklistId, items } = apply(create);
    const select = {
      action: 'select',
      purpose,
      checklistId,
      targetId: target.id,
      targetHash: overview(p).targets[0].hash,
    };
    assert.throws(
      () => apply({ ...select, purpose: purpose === 'test' ? 'review' : 'test' }),
      /用途/,
    );
    assert.throws(() => apply({ ...select, targetHash: 'old' }), /変更/);
    const run = apply(select);
    assert.deepEqual(run.specIds, target.specIds);
    assert.deepEqual(
      p.links.map((x) => x.toId),
      [target.id, checklistId],
    );
    const record = {
      action: 'record',
      inspectionId: run.id,
      itemId: items[0].id,
      status: 'fail',
      location: 'a.js:3',
      reason: '空欄を許可',
    };
    for (const field of ['itemId', 'status', 'location', 'reason'])
      assert.throws(() => apply({ ...record, [field]: ' ' }));
    assert.equal(run.items[0].status, 'pending');
    apply(record);
    assert.equal(run.items[0].reason, record.reason);
    assert.equal(run.items[0].location, record.location);
    assert.equal(run.items[1].status, 'pending');
    apply({ ...record, itemId: items[1].id, status: 'pass', reason: '上限あり' });
    const update = {
      ...create,
      action: 'update',
      checklistId,
      items: [{ id: items[0].id, text: '空白' }],
    };
    assert.throws(() => apply({ ...update, items: [items[0], items[0]] }), /重複/);
    assert.equal(apply(update).items[0].id, items[0].id);
    assert.equal(run.items[0].text, '必須');
    target.hash = 'v2';
    assert.equal(overview(p).inspections[0].needsReview, true);
    assert.throws(() => apply(record), /再選択/);
    const next = apply({ ...select, targetHash: overview(p).targets[0].hash });
    assert.equal(next.items[0].status, 'pending');
    apply({ action: 'delete', checklistId });
    assert.equal(p.checklists.length, 0);
    assert.throws(() => apply(select), /観点表/);
    assert.equal(overview(p).inspections[0].items[1].status, 'pass');
    assert.notEqual(apply(create).id, checklistId);
  });
}

test('ナレッジの出典を保持し、同一表内だけ重複を防ぐ', () => {
  const p = { links: [], records: ['K1', 'K2'].map((id) => ({ id, type: 'knowledge' })) };
  const apply = (input) => applyInspection(p, input, trace);
  const create = () =>
    apply({ action: 'create', purpose: 'test', title: '確認', items: [{ text: '必須' }] });
  const table = create();
  const add = { action: 'addItem', checklistId: table.id, text: ' 空白 ', sourceKnowledgeId: 'K1' };
  const { item, created } = apply(add);
  assert.ok(created);
  assert.equal(item.text, '空白');
  assert.deepEqual(apply({ ...add, text: '空白', sourceKnowledgeId: 'K2' }), {
    item,
    created: false,
  });
  assert.equal(item.sourceKnowledgeId, 'K1');
  const link = { fromId: 'K1', toId: table.id, relation: 'contributesToChecklist' };
  assert.deepEqual(p.links, [link]);
  assert.equal(apply({ ...add, text: '必須', sourceKnowledgeId: 'K2' }).created, false);
  assert.deepEqual(p.links, [link]);
  assert.equal(apply({ ...add, checklistId: create().id }).created, true);
  const otherLink = p.links[1];
  const another = apply({ ...add, sourceKnowledgeId: 'K2', text: '文字数' }).item;
  const update = { action: 'update', checklistId: table.id, purpose: 'test', title: '確認' };
  apply({ ...update, items: [item, another] });
  assert.equal(p.links.length, 3);
  apply({ ...update, items: [item] });
  assert.deepEqual(p.links, [link, otherLink]);
  apply({ action: 'delete', checklistId: table.id });
  assert.deepEqual(p.links, [otherLink]);
});
