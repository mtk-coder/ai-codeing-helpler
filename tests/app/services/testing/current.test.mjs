import test from 'node:test';
import assert from 'node:assert/strict';
import { current, fingerprint } from '../../../../app/services/testing/current.mjs';

test('設計本文を変更すると照合済みのケースは古くなる', () => {
  const change = { id: 'CHANGE-x', specIds: ['SPEC-x'] };
  const project = {
    records: [change, { id: 'DESIGN-x', specIds: change.specIds }],
    documents: [{ id: 'DESIGN-x', content: '初版' }],
  };
  const row = {
    changeId: change.id,
    designId: 'DESIGN-x',
    specIds: change.specIds,
    sourceHash: fingerprint(project, change, 'DESIGN-x'),
  };
  assert.ok(current(project, row));
  project.documents[0].content = '修正';
  assert.equal(current(project, row), false);
});
