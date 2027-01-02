import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  reasonsFor,
  requestVersions,
  soundRequest,
  unsoundRequests,
  usedDigest,
} from '../../../app/core/change-requests.mjs';
import { digest } from '../../../app/core/patch.mjs';

const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(digest);
const edit = (before, after, at, specId = 'SPEC-1') => ({ specId, before, after, at });
function request(number, edits, specs = []) {
  const row = { id: 'CR-' + number, number, title: '題名' + number, history: [{ specs }], edits };
  return { ...row, used: usedDigest(row) };
}

test('採否の時の版と直す前後の版を読み、一部でも欠けるか変われば読めない記録とする', () => {
  const row = request(1, [edit(a, b, '1')], [{ id: 'SPEC-1', version: a }]);
  assert.deepEqual(requestVersions(row), [
    ['SPEC-1', a],
    ['SPEC-1', a],
    ['SPEC-1', b],
  ]);
  assert.equal(soundRequest(row), true);
  assert.equal(soundRequest(request(2, [])), true);
  for (const broken of [{ edits: [] }, { history: [] }, { used: '' }, { edits: null }])
    assert.equal(soundRequest({ ...row, ...broken }), false);
  assert.equal(soundRequest(request(1, [edit(a, 'x', '1')])), false);
  assert.deepEqual(
    [undefined, [], [row], [row, null], null, 'x'].map(unsoundRequests),
    [0, 0, 0, 1, 1, 1],
  );
});

test('変更の理由になる変更要求を順にたどり、残していない変更があれば区別する', () => {
  const range = { specId: 'SPEC-1', from: a, to: c, since: '1' };
  const numbers = (rows, more) => {
    const found = reasonsFor({ changeRequests: rows }, { ...range, ...more });
    return found && [found.requests.map((row) => row.number), found.rest, found.unclear];
  };
  assert.equal(numbers(undefined), null, '変更要求を使わない案件には何も示さない');
  const first = request(1, [edit(a, b, '2')]);
  const second = request(2, [edit(b, c, '3'), edit(d, a, '1'), edit(a, d, '3', 'SPEC-2')]);
  assert.deepEqual(numbers([second, first]), [[1, 2], false, false]);
  assert.deepEqual(numbers([first]), [[1], true, false]);
  assert.deepEqual(numbers([second]), [[2], true, false]);
  assert.deepEqual(numbers([request(3, [])]), [[], true, false]);
  assert.deepEqual(numbers([first, second], { to: d }), [[1, 2], true, false]);
  assert.deepEqual(numbers([first, { ...second, used: '' }]), [[1], true, true]);
});
