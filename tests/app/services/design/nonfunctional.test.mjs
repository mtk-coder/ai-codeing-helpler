import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  categories,
  editNonfunctional,
  nonfunctionalEvidence,
  readNonfunctional,
  textLimit,
} from '../../../../app/services/design/nonfunctional.mjs';

const keys = categories.map((row) => row.key);
const states = (project) => readNonfunctional(project).items.map((row) => row.state);
const edit = (project, items) =>
  editNonfunctional(project, { revision: project.nonfunctional?.revision ?? null, items });

test('6分類の説明と記入例があり、例を値として返さない', () => {
  assert.deepEqual(
    categories.map((row) => row.name),
    [
      '可用性',
      '性能・拡張性',
      '運用・保守性',
      '移行性',
      'セキュリティ',
      'システム環境・エコロジー',
    ],
  );
  for (const row of categories)
    for (const text of [row.description, row.targetExample, row.reasonExample])
      assert.ok(text.trim());
  const about = (key) => categories.find((row) => row.key === key).description;
  assert.match(about('availability'), /災害/);
  assert.match(about('security'), /外からの不正な利用/);
  const project = { id: 'P' };
  for (const row of readNonfunctional(project).items)
    assert.deepEqual([row.decision, row.target, row.reason, row.state], ['', '', '', '未入力']);
  assert.deepEqual(project, { id: 'P' }, '読むだけでは案件に書き込まない');
});

test('判断・目標値・理由を残し、足りないものを区別する', () => {
  const project = { id: 'P' };
  edit(project, {
    availability: { decision: 'needed', target: '4時間以内に復旧' },
    performance: { decision: 'needed', target: ' \n' },
    operation: { decision: 'unneeded', reason: '試作のため' },
    migration: { decision: 'unneeded' },
    security: { decision: 'undecided' },
  });
  assert.deepEqual(states(project), [
    '入力済み',
    '目標値が空',
    '入力済み',
    '理由が空',
    '未定',
    '未入力',
  ]);
  assert.equal(readNonfunctional(project).items[0].target, '4時間以内に復旧');
  // 送らなかった分類と、判断を変えたときの以前の文は消さない。
  edit(project, { availability: { decision: 'unneeded', reason: '不要にした' } });
  const [first, , third] = readNonfunctional(project).items;
  assert.deepEqual([first.target, first.reason], ['4時間以内に復旧', '不要にした']);
  assert.equal(third.reason, '試作のため');
  edit(project, { operation: { decision: '' } });
  assert.equal(states(project)[2], '未入力');
});

test('別のタブで保存された版と、不正な入力は何も変えずに断る', () => {
  const project = { id: 'P' };
  edit(project, { security: { decision: 'undecided' } });
  const before = structuredClone(project);
  const { revision } = project.nonfunctional;
  const items = { security: { decision: 'needed' } };
  for (const input of [{ revision: null, items }, { revision: 'old', items }, { items }])
    assert.throws(() => editNonfunctional(project, input), /別の画面/);
  for (const bad of [
    undefined,
    null,
    [],
    {},
    { other: { decision: 'needed' } },
    { toString: { decision: 'needed' } },
    { security: null },
    { security: { decision: 'maybe' } },
    { security: { decision: 'needed', target: 3 } },
    { security: { decision: 'needed', target: '\ud800' } },
    { security: { decision: 'needed', target: 'あ'.repeat(textLimit + 1) } },
    { availability: { decision: 'needed' }, security: { decision: 'maybe' } },
  ])
    assert.throws(() => editNonfunctional(project, { revision, items: bad }));
  assert.deepEqual(project, before);
  // 隠れている欄が原因でも直せるよう、分類と欄の名前を示す。
  const long = 'あ'.repeat(textLimit + 1);
  for (const [row, message] of [
    [{ decision: 'unneeded', target: long }, /「運用・保守性」の目標値は1000文字以内/],
    [{ decision: 'needed', reason: long }, /「運用・保守性」の不要の理由は1000文字以内/],
  ])
    assert.throws(
      () => editNonfunctional(project, { revision, items: { operation: row } }),
      message,
    );
  edit(project, { security: { decision: 'needed', target: 'あ'.repeat(textLimit) } });
  assert.notEqual(project.nonfunctional.revision, revision);
});

test('欄がない古い案件と、読めない値は未入力として開き、保存し直せる', () => {
  for (const nonfunctional of [
    undefined,
    null,
    'x',
    {},
    { items: null },
    { revision: 3, items: [] },
    { items: { availability: null, security: { decision: 'later', target: 3 } } },
  ]) {
    const project = { id: 'P', ...(nonfunctional === undefined ? {} : { nonfunctional }) };
    assert.deepEqual(states(project), Array(6).fill('未入力'));
    const { revision } = readNonfunctional(project);
    assert.equal(revision, null);
    editNonfunctional(project, { revision, items: { security: { decision: 'undecided' } } });
    assert.equal(states(project)[4], '未定');
  }
});

test('未入力の案件は1件だけ、入力を始めた案件は分類ごとに根拠を示す', () => {
  const project = { id: 'P' };
  const blank = [{ state: '未確認', reason: '非機能要件は未入力' }];
  assert.deepEqual(nonfunctionalEvidence(project), blank);
  edit(project, Object.fromEntries(keys.map((key) => [key, { decision: '' }])));
  assert.deepEqual(nonfunctionalEvidence(project), blank, '空のまま保存しても増やさない');
  edit(project, {
    availability: { decision: 'needed', target: '秘密の目標' },
    performance: { decision: 'needed' },
    operation: { decision: 'undecided' },
    migration: { decision: 'unneeded', reason: '秘密の理由' },
    security: { decision: 'unneeded' },
  });
  assert.deepEqual(
    nonfunctionalEvidence(project).map((row) => row.state + ' ' + row.reason),
    [
      '確認済み 非機能要件「可用性」：必要・目標値あり',
      '不足 非機能要件「性能・拡張性」：必要だが目標値が空',
      '不足 非機能要件「運用・保守性」：未定',
      '確認済み 非機能要件「移行性」：不要・理由あり',
      '不足 非機能要件「セキュリティ」：不要の理由が空',
      '未確認 非機能要件「システム環境・エコロジー」：未入力',
    ],
  );
});
