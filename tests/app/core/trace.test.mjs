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
