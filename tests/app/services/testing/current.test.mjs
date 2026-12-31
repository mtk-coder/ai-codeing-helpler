import test from 'node:test';
import assert from 'node:assert/strict';
import {
  conditions,
  current,
  fingerprint,
  replacementKey,
} from '../../../../app/services/testing/current.mjs';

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

test('候補の版だけが変わった場合は置換でき、照合値と異なる試験条件は区別する', () => {
  const row = {
    changeId: 'CHANGE-a',
    designId: 'DESIGN-a',
    title: '数量',
    kind: 'unit',
    specIds: ['SPEC-a'],
    input: 1,
    expected: '保存',
    steps: ['登録'],
    proposal: { category: '正常系', key: 'old', identity: 'v1' },
  };
  const fresh = { ...row, proposal: { ...row.proposal, key: 'new', identity: 'v2' } };
  assert.notEqual(conditions(row), conditions(fresh));
  assert.equal(replacementKey(row), replacementKey(fresh));
  for (const patch of [
    { changeId: 'CHANGE-b' },
    { designId: 'DESIGN-b' },
    { title: '金額' },
    { kind: 'integration' },
    { specIds: ['SPEC-b'] },
    { input: 2 },
    { expected: '拒否' },
    { steps: ['変更'] },
    { proposal: undefined },
    { proposal: { ...row.proposal, category: '境界値' } },
  ])
    assert.notEqual(replacementKey(row), replacementKey({ ...fresh, ...patch }));
});
