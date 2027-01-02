import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  approvalSignoffs,
  checkSignoffs,
  history,
  index,
  nameLimit,
  readName,
  runSignoffs,
  saveName,
  sign,
} from '../../../../app/services/projects/signoffs.mjs';

const at = (n) => '2027-01-0' + n + 'T03:04:05.000Z';

test('表示名は前後の空白を除いて登録簿の共通の欄に置き、空なら欄ごと消す', () => {
  const db = { projects: [] };
  assert.equal(readName(db), null);
  assert.equal(saveName(db, '　田中 花子 '), '田中 花子');
  assert.deepEqual(db, { projects: [], displayName: '田中 花子' });
  assert.equal(saveName(db, 'あ'.repeat(nameLimit)).length, nameLimit);
  for (const bad of [
    'あ'.repeat(nameLimit + 1),
    'a\nb',
    'a\u0000',
    'a\u202eb',
    '\u{1f468}\u200d\u{1f469}',
    '\ud800',
    1,
    null,
    undefined,
  ]) {
    assert.throws(() => saveName(db, bad), /50文字以内の1行.*見えない文字.*絵文字は使えません/);
    assert.equal(readName(db).length, nameLimit, '誤った入力で前の名前を消さない');
  }
  assert.equal(saveName(db, ' \u3000'), null);
  assert.ok(!('displayName' in db));
  for (const broken of [1, {}, '', ' ', 'a\nb'])
    assert.equal(readName({ displayName: broken }), null);
});

test('操作した時点の名前を残し、後で表示名を変えても過去の名前は変わらない', () => {
  const db = {};
  const project = { records: [] };
  sign(db, project, 'designCheck', 'D', { specIds: ['S'] }, at(1));
  saveName(db, '田中');
  sign(db, project, 'designCheck', 'D', { specIds: ['S'] }, at(2));
  saveName(db, '佐藤');
  sign(db, project, 'designCheck', 'other', {}, at(3));
  assert.deepEqual(history(project, 'designCheck', 'D'), [
    { at: at(2), name: '田中', specIds: ['S'] },
    { at: at(1), name: null, specIds: ['S'] },
  ]);
  assert.match(sign(db, project, 'reject', 'X').at, /^\d{4}-.*Z$/);
  assert.deepEqual(project.records, [], '共通の索引には加えない');
});

test('名前の記録がない以前の確認は、残っている日時だけを示し、推測で埋めない', () => {
  const db = { displayName: '田中' };
  const project = {};
  assert.deepEqual(history(project, 'securityConfirm', 'R'), []);
  sign(db, project, 'securityConfirm', 'R', {}, at(2));
  assert.deepEqual(history(project, 'securityConfirm', 'R', [at(1), at(2), undefined]), [
    { at: at(2), name: '田中' },
    { at: at(1) },
    { at: null },
  ]);
  for (const signoffs of [
    null,
    {},
    'x',
    [
      null,
      1,
      { kind: 'securityConfirm' },
      { kind: 'securityConfirm', targetId: 'R', at: 3, name: 4 },
    ],
  ])
    assert.deepEqual(
      history({ signoffs }, 'securityConfirm', 'R', [at(1)]).filter((r) => r.at),
      [{ at: at(1) }],
    );
  // 壊れた欄があっても、次の操作は記録できる。
  const broken = { signoffs: {} };
  sign(db, broken, 'reject', 'C', {}, at(1));
  assert.equal(history(broken, 'reject', 'C').length, 1);
});

test('判定は内容が一致する最新の記録だけを使い、違えば記録なしにする', () => {
  const db = { displayName: '田中' };
  const project = {};
  const run = {
    id: 'RUN',
    items: [
      { id: 'A', status: 'pass', location: 'a', reason: 'b' },
      { id: 'B', status: 'pending' },
      { id: 'C', status: 'fail', location: 'a', reason: 'b' },
    ],
  };
  const judge = (itemId, n) => checkSignoffs.record(db, project, run, itemId, at(n));
  checkSignoffs.start(db, project, run, at(1));
  judge('A', 2);
  const view = runSignoffs(index(project), run);
  assert.deepEqual(view.started, { at: at(1), name: '田中' });
  assert.deepEqual(view.items, { A: { at: at(2), name: '田中' }, C: null });
  assert.deepEqual(view.history, [{ at: at(2), name: '田中', itemId: 'A', status: 'pass' }]);
  // 以前のアプリで判定を直した場合は、別の判定の名前を当てはめない。
  run.items[0].reason = '直した理由';
  assert.equal(runSignoffs(index(project), run).items.A, null);
  assert.equal(runSignoffs(index({}), run).started, null);
});

test('承認は順番と日時の両方が合う記録だけを使い、却下は新しい順に返す', () => {
  const db = { displayName: '田中' };
  const project = {};
  const change = { id: 'C', approvals: [{ appliedAt: at(1) }, { appliedAt: at(2) }, {}] };
  sign(db, project, 'approve', 'C', { approval: 1 }, at(2));
  sign(db, project, 'approve', 'C', { approval: 0 }, at(3));
  sign(db, project, 'reject', 'C', { digest: 'd' }, at(1));
  sign(db, project, 'reject', 'C', { digest: 'e' }, at(3));
  assert.deepEqual(approvalSignoffs(index(project), change), {
    approvals: [{ at: at(1) }, { at: at(2), name: '田中' }, { at: null }],
    rejections: [
      { at: at(3), name: '田中', digest: 'e' },
      { at: at(1), name: '田中', digest: 'd' },
    ],
  });
  assert.deepEqual(approvalSignoffs(index({}), { id: 'C' }), { approvals: [], rejections: [] });
});
