import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createId,
  upsertRecord,
  removeRecord,
  linkRecords,
  related,
} from '../../../app/core/trace.mjs';

test('仕様と作業を双方向に検索し、改名時もIDを維持する', () => {
  const p = { records: [], links: [] };
  const [a, b, t, x] = ['SPEC', 'SPEC', 'TASK', 'TEST'].map(createId);
  assert.match(a, /^SPEC-[a-f0-9-]{36}$/);
  assert.notEqual(a, b);
  assert.throws(() => createId('../'));
  for (const id of [a, b]) upsertRecord(p, { id, title: '仕様' });
  upsertRecord(p, { id: t, title: '作業', specIds: [a, b] });
  upsertRecord(p, { id: x, title: '結果' });
  const edge = { fromId: t, toId: x, relation: '検証' };
  linkRecords(p, edge);
  linkRecords(p, edge);
  linkRecords(p, { fromId: x, toId: t, relation: '対象' });
  assert.equal(p.links.length, 2);
  assert.deepEqual(
    related(p, a).records.map((r) => r.id),
    [a, t, x],
  );
  assert.equal(related(p, x).records.length, 4);
  upsertRecord(p, { id: t, title: '改名' });
  assert.equal(related(p, b).records[1].title, '改名');
  assert.throws(() => linkRecords(p, { ...edge, toId: 'missing' }));
  removeRecord(p, a);
  assert.deepEqual(p.records[1].specIds, [b]);
  removeRecord(p, t);
  assert.deepEqual(p.links, []);
  assert.throws(() => upsertRecord(p, { id: t, title: '再利用' }));
  assert.throws(() => related(p, t));
});

test('共有表に追加した出典から過去の別仕様の提案へ波及しない', () => {
  const p = { records: [], links: [], inspections: [] };
  const table = {
    id: 'CHECKLIST-1',
    purpose: 'implementation',
    items: [{ id: 'ITEM-B', sourceKnowledgeId: 'K-B' }],
  };
  p.checklists = [table];
  const add = (id, specIds = [], fields = {}) =>
    upsertRecord(p, { id, title: id, specIds, ...fields });
  const link = (fromId, toId, relation) => linkRecords(p, { fromId, toId, relation });
  const ids = (id) => related(p, id).records.map((r) => r.id);
  for (const suffix of ['A', 'B']) {
    add('SPEC-' + suffix);
    add('K-' + suffix, ['SPEC-' + suffix], { type: 'knowledge' });
  }
  add(table.id);
  link('K-B', table.id, 'contributesToChecklist');
  function propose(id, itemId) {
    add(id, ['SPEC-B'], {
      checklistId: table.id,
      checklist: structuredClone(table),
      blocks: [{ itemId }],
      approvals: [],
    });
    link(table.id, id, 'guides');
  }
  propose('CHANGE-old', 'ITEM-B');
  assert.ok(ids('SPEC-B').includes('CHANGE-old'));
  assert.ok(!ids('SPEC-A').includes('CHANGE-old'));
  table.items.push({ id: 'ITEM-A', sourceKnowledgeId: 'K-A' });
  link('K-A', table.id, 'contributesToChecklist');
  assert.ok(!ids('SPEC-A').includes('CHANGE-old'));
  assert.ok(!ids('CHANGE-old').includes('K-A'));
  assert.ok(!ids('CHANGE-old').includes('SPEC-A'));
  assert.ok(ids('CHANGE-old').includes('K-B'));
  assert.ok(ids('SPEC-B').includes('CHANGE-old'));
  assert.ok(related(p, 'SPEC-A').links.some((l) => l.toId === table.id));
  assert.ok(related(p, 'CHANGE-old').links.some((l) => l.fromId === table.id));
  assert.ok(ids(table.id).includes('CHANGE-old'));
  assert.ok(ids(table.id).includes('K-A'));
  propose('CHANGE-new', 'ITEM-A');
  propose('CHANGE-unused', 'ITEM-B');
  add('CHANGE-legacy', ['SPEC-B'], { checklistId: table.id });
  link(table.id, 'CHANGE-legacy', 'guides');
  const before = structuredClone(p);
  assert.ok(ids('SPEC-A').includes('CHANGE-new'));
  assert.ok(ids('CHANGE-new').includes('SPEC-A'));
  assert.ok(!ids('K-A').includes('CHANGE-unused'));
  assert.ok(!ids('K-A').includes('CHANGE-legacy'));
  assert.deepEqual(p, before);
  const proposal = p.records.find((r) => r.id === 'CHANGE-new');
  proposal.approvals.push({ checklistId: table.id, blocks: proposal.blocks });
  proposal.blocks = [];
  assert.ok(ids('K-A').includes(proposal.id));
  link('K-A', 'CHANGE-legacy', 'direct');
  assert.ok(ids('SPEC-A').includes('CHANGE-legacy'));
});

test('観点表を使った確認から無関係な提案へ進まず、選択時の出典だけをたどる', () => {
  const p = { records: [], links: [], inspections: [] };
  for (const id of [
    'K1',
    'K2',
    'TABLE',
    'INSPECTION-old',
    'INSPECTION-new',
    'CHANGE-x',
    'TEST-old',
  ]) {
    upsertRecord(p, { id, title: id });
  }
  for (const fromId of ['K1', 'K2'])
    linkRecords(p, { fromId, toId: 'TABLE', relation: 'contributesToChecklist' });
  for (const fromId of ['INSPECTION-old', 'INSPECTION-new', 'TEST-old'])
    linkRecords(p, { fromId, toId: 'TABLE', relation: 'uses' });
  linkRecords(p, { fromId: 'TABLE', toId: 'CHANGE-x', relation: 'guides' });
  p.inspections.push({
    id: 'INSPECTION-new',
    checklistId: 'TABLE',
    items: [{ id: 'I', sourceKnowledgeId: 'K1' }],
  });
  const ids = (id) => related(p, id).records.map((r) => r.id);
  assert.deepEqual(ids('INSPECTION-old'), ['TABLE', 'INSPECTION-old']);
  assert.deepEqual(ids('INSPECTION-new'), ['K1', 'TABLE', 'INSPECTION-new']);
  assert.deepEqual(ids('TEST-old'), ['TABLE', 'TEST-old']);
  assert.ok(ids('K1').includes('INSPECTION-new'));
  assert.ok(!ids('K2').includes('INSPECTION-new'));
  assert.equal(related(p, 'TABLE').links.length, 6);
});

test('AI指示から規約へのusesは観点表として扱わない', () => {
  const p = { records: ['instruction', 'rule', 'reference'].map((id) => ({ id })), links: [] };
  linkRecords(p, { fromId: 'instruction', toId: 'rule', relation: 'uses' });
  linkRecords(p, { fromId: 'rule', toId: 'reference', relation: 'refers' });
  assert.equal(related(p, 'instruction').records.length, 3);
});
