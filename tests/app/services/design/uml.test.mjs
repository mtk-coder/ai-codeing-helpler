import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentLimit, editDiagram, kindOf, kinds } from '../../../../app/services/design/uml.mjs';
import { screens } from '../../../../front/layouts/routes.js';

test('UMLの8種は画面のタブと同じ順序・名前で、代用の記法には注記がある', () => {
  assert.deepEqual(kinds.map(({ key, name }) => [key, name]), Object.entries(screens.get('/uml')));
  assert.equal(kinds.length, 8);
  assert.deepEqual(
    kinds.filter((kind) => kind.note).map((kind) => kind.key),
    ['object', 'activity', 'component', 'deployment'],
  );
  for (const { note } of kinds) if (note) assert.match(note, /正式な UML 記法ではありません/);
  assert.equal(kindOf('constructor'), undefined);
});

test('空の登録・同種の複数登録・更新・削除を版で照合し、ほかの設計データに加えない', () => {
  const project = { documents: [{ id: 'SPEC-a' }], records: [], links: [] };
  const before = structuredClone(project);
  const empty = editDiagram(project, { action: 'create', kind: 'class' });
  assert.match(empty.id, /^UML-[0-9a-f-]{36}$/);
  assert.deepEqual([empty.title, empty.content], ['', '']);
  const second = editDiagram(project, { action: 'create', kind: 'class', title: ' 会員 ', content: 'x' });
  assert.equal(second.title, '会員');
  const next = editDiagram(project, { action: 'update', id: empty.id, revision: empty.revision, content: 'y' });
  assert.notEqual(next.revision, empty.revision);
  for (const action of ['update', 'delete'])
    assert.throws(
      () => editDiagram(project, { action, id: empty.id, revision: empty.revision }),
      /別の画面で更新/,
    );
  assert.deepEqual(project.umlDiagrams, [next, second]);
  editDiagram(project, { action: 'delete', id: next.id, revision: next.revision });
  assert.throws(() => editDiagram(project, { action: 'update', id: next.id }), /削除/);
  assert.deepEqual(project.umlDiagrams, [second]);
  delete project.umlDiagrams;
  assert.deepEqual(project, before);
});

test('種類・大きさ・文字列の不正を拒否し、登録内容を変えない', () => {
  const project = {};
  const row = editDiagram(project, { action: 'create', kind: 'state' });
  for (const input of [
    { action: 'create', kind: 'other' },
    { action: 'create', kind: 'state', id: 'UML-x' },
    { action: 'create', kind: 'state', content: 'x'.repeat(contentLimit + 1) },
    { action: 'create', kind: 'state', title: 'x'.repeat(201) },
    { action: 'create', kind: 'state', content: '\ud800' },
    { action: 'create', kind: 'state', content: null },
    { action: 'update', id: row.id, revision: row.revision, kind: 'class' },
    { action: 'other', id: row.id, revision: row.revision },
  ])
    assert.throws(() => editDiagram(project, input));
  assert.deepEqual(project.umlDiagrams, [row]);
});
