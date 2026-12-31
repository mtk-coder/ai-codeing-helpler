import test from 'node:test';
import assert from 'node:assert/strict';
import {
  documentRows,
  documentsVersion,
  referenceDocuments,
} from '../../../../app/services/ai-rules/references.mjs';

function fixture() {
  const rows = {
    tasks: [{ id: 'TASK-a', title: '作業', description: '説明' }],
    documents: [
      { id: 'SPEC-a', type: 'SPEC', title: '仕様', content: '仕様本文' },
      { id: 'DESIGN-a', type: 'DESIGN', title: '設計', content: '設計本文' },
      { id: 'SPEC-other', type: 'SPEC', title: '別件', content: '別件', projectId: 'P2' },
    ],
    checklists: [
      {
        id: 'CHECKLIST-a',
        purpose: 'test',
        title: '観点',
        items: [{ text: '境界' }, { text: '削除済み', deletedAt: 'x' }],
      },
      { id: 'CHECKLIST-old', purpose: 'test', title: '廃止', items: [] },
    ],
  };
  const rules = [{ id: 'RULE-a', title: '規約', text: '規約本文' }];
  return {
    id: 'P1',
    ...rows,
    retiredChecklistIds: ['CHECKLIST-old'],
    aiRules: { rules },
    records: [...rows.tasks, ...rows.documents, ...rows.checklists, ...rules],
  };
}

test('案件内の有効な資料だけを同じ形式で返し、改訂を版で区別する', () => {
  const project = fixture();
  assert.deepEqual(
    [...documentRows(project).keys()],
    ['TASK-a', 'SPEC-a', 'DESIGN-a', 'CHECKLIST-a', 'RULE-a'],
  );
  const ids = ['CHECKLIST-a', 'SPEC-a'];
  assert.deepEqual(referenceDocuments(project, ids), [
    { label: '観点表「観点（テスト）」', text: '観点表　観点（テスト）\n境界' },
    { label: '仕様書「仕様」', text: '仕様書　仕様\n仕様本文' },
  ]);
  const version = documentsVersion(project, ids);
  project.documents[1].content = '添付していない設計の改訂';
  assert.equal(documentsVersion(project, ids), version);
  project.checklists[0].items[0].text = '境界と空欄';
  assert.notEqual(documentsVersion(project, ids), version);
});

test('オフの Tool の資料は本文と名称を読まず、別案件・廃止・索引外は添付できない', () => {
  const project = fixture();
  project.toolSettings = { revision: 1, disabled: ['get_viewpoints'], tests: [] };
  assert.deepEqual(documentRows(project).get('CHECKLIST-a'), {
    id: 'CHECKLIST-a',
    kind: '観点表',
    allowed: false,
  });
  assert.throws(() => referenceDocuments(project, ['CHECKLIST-a']), /get_viewpoints がオフ/);
  for (const id of ['SPEC-other', 'CHECKLIST-old', 'check_phase_gate:P1'])
    assert.throws(() => referenceDocuments(project, [id]), /添付できない資料/);
  project.records = project.records.filter((r) => r.id !== 'SPEC-a');
  assert.throws(() => referenceDocuments(project, ['SPEC-a']), /添付できない資料/);
});
