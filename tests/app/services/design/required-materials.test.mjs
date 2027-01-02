import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  countLimit,
  readRequired,
  removeRequired,
  requiredEvidence,
  requiredPhases,
  saveRequired,
} from '../../../../app/services/design/required-materials.mjs';
import { titleLimit } from '../../../../app/services/design/baselines.mjs';
import { evidenceKinds } from '../../../../app/services/tasks/phase-gate.mjs';
import { overview } from '../../../../app/services/tasks/phase-decisions.mjs';

function sample() {
  const project = {
    id: 'P',
    records: [],
    links: [],
    documents: [
      { id: 'SPEC-1', type: 'SPEC', title: '受付', content: 'A' },
      { id: 'DESIGN-1', type: 'DESIGN', title: '画面', content: 'B' },
    ],
    umlDiagrams: [{ id: 'UML-1', kind: 'class', title: '構造', content: 'classDiagram' }],
  };
  const add = (title, documentId = null, phase = 'design') =>
    saveRequired(project, { phase, title, documentId });
  const rows = () => readRequired(project).rows;
  const edit = (id, more) => {
    const { phase, title, documentId, revision } = rows().find((row) => row.id === id);
    return saveRequired(project, { id, phase, title, documentId, revision, ...more });
  };
  const states = () => rows().map((row) => row.state + ' ' + row.reason);
  return { project, add, rows, edit, states };
}

test('工程ごとの名前に資料を割り当て、足りないものと確かめられないものを分けて示す', () => {
  const { project, add, rows, edit, states } = sample();
  assert.deepEqual([rows(), requiredEvidence(project)], [[], []]);
  const spec = add(' 受付の仕様書 ', 'SPEC-1', 'requirements');
  assert.match(spec.id, /^NEED-[0-9a-f-]{36}$/);
  assert.equal(spec.title, '受付の仕様書');
  const screen = add('画面設計書', 'DESIGN-1');
  const diagram = add('構造の図', 'UML-1', 'build');
  add('テスト計画書', null, 'test');
  assert.deepEqual(states(), [
    '確認済み 登録済み',
    '確認済み 登録済み',
    '確認済み 登録済み',
    '不足 割り当てなし',
  ]);
  assert.deepEqual(
    requiredEvidence(project).map(({ kind, state, reason, ids }) => [kind, state, reason, ids]),
    [
      ['requiredSpec', '確認済み', '必要な資料「受付の仕様書」：登録済み', [spec.id, 'SPEC-1']],
      ['requiredDesign', '確認済み', '必要な資料「画面設計書」：登録済み', [screen.id, 'DESIGN-1']],
      ['requiredPlan', '確認済み', '必要な資料「構造の図」：登録済み', [diagram.id, 'UML-1']],
      ['requiredTest', '不足', '必要な資料「テスト計画書」：割り当てなし', [rows()[3].id, null]],
    ],
  );
  project.documents[0].content = ' \n';
  project.documents[1].content = null;
  project.umlDiagrams[0].content = '';
  assert.deepEqual(states().slice(0, 3), [
    '不足 割り当てた資料の本文なし',
    '未確認 割り当てた資料の本文を読めない',
    '不足 割り当てた資料の本文なし',
  ]);
  // 同じ資料を、別の名前にも割り当てられる。
  project.documents[0].content = 'A';
  edit(rows()[3].id, { documentId: 'SPEC-1' });
  assert.equal(states()[3], '確認済み 登録済み');
});

test('割り当てた資料を削除すると不足と示し、名前だけを直しても、外しても行き止まりにならない', () => {
  const { project, add, rows, edit, states } = sample();
  const { id } = add('画面設計書', 'DESIGN-1');
  const removed = project.documents.pop();
  assert.deepEqual(states(), ['不足 割り当てた資料が削除済み']);
  assert.match(readRequired(project).rows[0].advice, /「直す」で選び直して/);
  edit(id, { title: '画面の設計書' });
  assert.deepEqual([rows()[0].title, rows()[0].documentId], ['画面の設計書', 'DESIGN-1']);
  edit(id, { documentId: null });
  assert.deepEqual(states(), ['不足 割り当てなし']);
  assert.throws(() => edit(id, { documentId: 'DESIGN-1' }), /見つかりません/);
  project.documents.push(removed);
  edit(id, { documentId: 'DESIGN-1' });
  // 資料の欄を読めないときは、削除したと言い切らない。
  project.documents = [null];
  assert.deepEqual(states(), ['未確認 割り当てた資料を読めない']);
  removeRequired(project, { id, revision: rows()[0].revision });
  assert.deepEqual(project.requiredMaterials, []);
  assert.deepEqual(requiredEvidence(project), []);
});

test('別の画面が先に変えた行は上書きせず、別の画面が足した行は残す', () => {
  const { project, add, rows, edit } = sample();
  const first = add('画面設計書');
  const { revision } = rows()[0];
  add('帳票設計書');
  edit(first.id, { documentId: 'DESIGN-1' });
  assert.throws(() => edit(first.id, { revision, title: '別名' }), /別の画面でこの資料が変わり/);
  assert.throws(() => removeRequired(project, { id: first.id, revision }), /変わりました/);
  assert.deepEqual(
    rows().map((row) => [row.title, row.documentId]),
    [
      ['画面設計書', 'DESIGN-1'],
      ['帳票設計書', null],
    ],
  );
  removeRequired(project, rows()[0]);
  assert.throws(
    () => saveRequired(project, { ...first, revision }),
    /別の画面で一覧から外されました/,
  );
});

test('想定外の入力と、応答を受け取れずに送り直した同じ名前を断る', () => {
  const { project, add, rows } = sample();
  for (const title of ['', ' ', 'a\nb', 'あ'.repeat(titleLimit + 1), '\ud800', null])
    assert.throws(() => add(title), /名前は100文字以内/);
  for (const phase of ['release', null, 'toString'])
    assert.throws(() => add('a', null, phase), /工程を選んで/);
  for (const id of ['DESIGN-x', undefined, 1, {}])
    assert.throws(
      () => saveRequired(project, { phase: 'design', title: 'a', documentId: id }),
      /見つかりません/,
    );
  assert.equal(project.requiredMaterials, undefined);
  add('画面設計書');
  assert.throws(() => add('画面設計書 '), /同じ名前/);
  add('画面設計書', null, 'test');
  while (rows().length < countLimit) add('資料' + rows().length);
  assert.throws(() => add('もう1件'), /100件まで/);
});

test('読めない記録は消さずに残して件数を示し、ほかの行は使い続けられる', () => {
  const broken = [
    null,
    'x',
    { id: 'NEED-1', phase: 'release', title: '移行手順', documentId: null },
  ];
  const { project, add, rows } = sample();
  project.requiredMaterials = structuredClone(broken);
  add('画面設計書');
  removeRequired(project, rows()[0]);
  assert.deepEqual(project.requiredMaterials, broken);
  assert.equal(readRequired(project).unreadable, 3);
  assert.deepEqual(requiredEvidence(project), [
    {
      kind: 'requiredSpec',
      state: '未確認',
      reason: '必要な資料の記録のうち3件を読めない',
      ids: [],
    },
  ]);
  project.requiredMaterials = { x: 1 };
  assert.equal(readRequired(project).unreadable, 1);
});

test('工程の分け方と根拠の種類が、工程の判定とそろっている', () => {
  const { phases } = overview({}, sample().project, () => null);
  assert.deepEqual(
    requiredPhases.map(({ key, name }) => [key, name]),
    phases.map(({ key, name }) => [key, name]),
  );
  for (const [i, { kind }] of requiredPhases.entries())
    assert.ok(phases[i].gate.some((row) => row.phase === evidenceKinds[kind].phase));
});
