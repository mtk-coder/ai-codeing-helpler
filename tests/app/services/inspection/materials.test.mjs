import test from 'node:test';
import assert from 'node:assert/strict';
import { materialChange, noteMaterials } from '../../../../app/services/inspection/materials.mjs';
import { textVersion } from '../../../../app/core/version.mjs';

function sample() {
  const specIds = ['SPEC-a'];
  const change = { id: 'CHANGE-a', taskId: 'TASK-a', specIds, approvals: [], blocks: [] };
  const doc = (id, type, extra) => ({ id, type, title: id, content: '本文 ' + id, ...extra });
  const project = {
    id: 'P',
    documents: [
      doc('SPEC-a', 'SPEC'),
      doc('SPEC-b', 'SPEC'),
      doc('SPEC-c', 'SPEC'),
      doc('DESIGN-a', 'DESIGN', { specIds }),
      doc('DESIGN-b', 'DESIGN', { specIds }),
      doc('FLOW-a', 'FLOW', { specIds }),
    ],
    plans: [{ id: 'PLAN-a', specIds, sourceIds: ['DESIGN-a', 'FLOW-a'] }],
    tasks: [{ id: 'TASK-a', planId: 'PLAN-a', specIds }],
    traceLinks: [],
    links: [],
    records: [change],
  };
  return { project, change };
}
const ids = (project, change) => Object.keys(noteMaterials(project, change).materials);

test('手動登録の変更案は、仕様、計画の出典、人が直接結び付けた資料だけを控える', () => {
  const { project, change } = sample();
  // 同じ仕様を持つだけの DESIGN-b は含めない。
  assert.deepEqual(ids(project, change), ['DESIGN-a', 'FLOW-a', 'SPEC-a']);
  project.traceLinks.push(
    { specId: 'SPEC-b', column: 'implementation', targetId: 'TASK-a', planId: 'PLAN-a' },
    { specId: 'SPEC-c', column: 'implementation', targetId: 'TASK-other', planId: 'PLAN-a' },
    { specId: 'SPEC-c', column: 'test', targetId: 'CHANGE-a', planId: 'PLAN-a' },
  );
  project.links.push({ fromId: 'TASK-a', toId: 'DESIGN-b', relation: 'spec-change-target' });
  assert.deepEqual(ids(project, change), ['DESIGN-a', 'DESIGN-b', 'FLOW-a', 'SPEC-a', 'SPEC-b']);
  // 計画もタスクもない変更案でも使える。
  assert.deepEqual(ids({ id: 'P', records: [] }, { id: 'CHANGE-z' }), []);
});

test('AI の変更案は、承認済みの分も含め、ブロックの根拠に挙げた資料だけを控える', () => {
  const { project, change } = sample();
  const block = (...sources) => ({
    chat: { references: sources.map(([kind, sourceId]) => ({ kind, sourceId })) },
  });
  change.approvals.push({ blocks: [block(['spec', 'SPEC-a'], ['rule', 'RULE-a'])] });
  change.blocks.push(block(['design', 'DESIGN-b'], ['viewpoint', 'CHECKLIST-a']));
  assert.deepEqual(ids(project, change), ['DESIGN-b', 'SPEC-a']);
});

test('本文の変更と削除だけを示し、空白・改行・名前・関係の変更では古くしない', () => {
  const { project, change } = sample();
  const run = noteMaterials(project, change);
  const design = project.documents.find((d) => d.id === 'DESIGN-a');
  assert.equal(materialChange(project, run), null);
  const before = design.content;
  Object.assign(design, { content: before + '  \r\n\r\n', title: '改名' });
  project.plans[0].sourceIds.push('SPEC-c');
  project.documents.find((d) => d.id === 'DESIGN-b').content = '関係のない変更';
  assert.equal(materialChange(project, run), null);
  design.content = '直した設計';
  assert.deepEqual(materialChange(project, run), {
    materials: [{ id: 'DESIGN-a', label: '設計書「改名」' }],
  });
  design.content = before;
  assert.equal(materialChange(project, run), null, '元の内容に戻せば有効に戻る');
  project.documents = project.documents.filter((d) => d !== design);
  assert.deepEqual(
    materialChange(project, run).materials.map((m) => [m.id, m.missing]),
    [['DESIGN-a', true]],
  );
});

test('控えのない以前の記録は変更なしとし、壊れた控えは変更ありとする', () => {
  const { project, change } = sample();
  const run = noteMaterials(project, change);
  assert.equal(materialChange(project, { id: 'INSPECTION-old' }), null);
  for (const broken of [
    { ...run, materials: { ...run.materials, 'SPEC-a': 'zz' } },
    { ...run, materials: { 'SPEC-a': textVersion('本文 SPEC-a') } },
    { ...run, materials: null },
    { materials: run.materials },
    { materialsDigest: run.materialsDigest },
  ])
    assert.deepEqual(materialChange(project, broken), { unreadable: true, materials: [] });
});

test('計画の出典に設計書がなければ、同じ仕様を持つ設計書も控える', () => {
  const { project, change } = sample();
  const [plan] = project.plans;
  project.documents.push(
    { id: 'DESIGN-c', type: 'DESIGN', title: '別', content: '別の仕様', specIds: ['SPEC-b'] },
    { id: 'DESIGN-d', type: 'DESIGN', title: '旧', content: '仕様の記録なし' },
  );
  const wide = ['DESIGN-a', 'DESIGN-b', 'SPEC-a'];
  // 仕様書から自動で作った計画は、仕様書だけを出典に持つ。
  plan.sourceIds = ['SPEC-a'];
  assert.deepEqual(ids(project, change), wide);
  // 図だけの出典と、削除した設計書だけの出典も同じ。
  plan.sourceIds = ['SPEC-a', 'FLOW-a', 'DESIGN-z'];
  assert.deepEqual(ids(project, change), ['DESIGN-a', 'DESIGN-b', 'FLOW-a', 'SPEC-a']);
  // 計画のない変更案も、仕様が分かれば控える。
  project.plans = [];
  assert.deepEqual(ids(project, { ...change, taskId: undefined }), wide);
  const run = noteMaterials(project, change);
  project.documents.find((d) => d.id === 'DESIGN-b').content = '直した設計';
  assert.deepEqual(
    materialChange(project, run).materials.map((m) => m.id),
    ['DESIGN-b'],
  );
});
