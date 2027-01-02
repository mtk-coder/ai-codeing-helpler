import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../../../../app/core/patch.mjs';
import { inspectionContext } from '../../../../app/services/security/recheck.mjs';
import {
  confirmation,
  owned,
  scannedRanges,
  standings,
} from '../../../../app/services/security/standing.mjs';

const patch = 'synthetic';
const change = {
  id: 'CHANGE-A',
  status: 'proposed',
  specIds: [],
  patch,
  digest: digest(patch),
  approvals: [],
};
const table = { id: 'T', items: ['secretLog'] };
const finding = { path: 'a.js', line: 5, item: 'secretLog' };
const at = (path, startLine, endLine) => ({ path, startLine, endLine });
let seq = 0;
const result = (scanned, findings = [], edits = {}) => ({
  id: 'SEC-' + ++seq,
  changeId: change.id,
  changeDigest: change.digest,
  context: inspectionContext(change),
  specIds: [],
  table,
  scanned,
  findings,
  ...edits,
});
const judge = (results, edits = {}) =>
  standings({ id: 'P', records: [change], security: { tables: [table], results }, ...edits }).map(
    (r) => r.standing,
  );

test('検査した行の範囲に本文を残さず、末尾の改行は行に数えない', () => {
  const ranges = scannedRanges([
    { path: 'a.js', startLine: 4, code: 'x\r\ny\r\n' },
    { path: 'b.js', startLine: 1, code: 'x' },
  ]);
  assert.deepEqual(ranges, [at('a.js', 4, 5), at('b.js', 1, 1)]);
});

test('以前の指摘の場所と項目をすべて検査した結果だけが、以前の結果を置き換える', () => {
  const old = result([at('a.js', 1, 9), at('b.js', 1, 9)], [finding]);
  const two = result(old.scanned, [finding, { ...finding, path: 'b.js' }]);
  for (const [row, scanned, edits, expected] of [
    [old, [at('a.js', 1, 9)], {}, 'covered'],
    [old, [at('b.js', 1, 9)], {}, 'found'],
    // 同じファイルでも、指摘の行を含まない部分だけの検査では外さない。
    [old, [at('a.js', 6, 9)], {}, 'found'],
    [old, [at('a.js', 1, 2), at('a.js', 5, 5)], {}, 'covered'],
    [two, [at('a.js', 1, 9)], {}, 'found'],
    [two, [at('a.js', 1, 9), at('b.js', 1, 9)], {}, 'covered'],
    // 指摘の項目を検査していない、別の表、別の変更案、範囲の記録がない。
    [old, [at('a.js', 1, 9)], { table: { ...table, items: ['permission'] } }, 'found'],
    [old, [at('a.js', 1, 9)], { table: { ...table, id: 'U' } }, 'found'],
    [old, [at('a.js', 1, 9)], { changeId: 'CHANGE-B' }, 'found'],
    [old, undefined, {}, 'found'],
    [{ ...old, scanned: undefined }, [at('a.js', 1, 9)], {}, 'found'],
    [{ ...old, findings: [{}] }, [at('a.js', 1, 9)], {}, 'found'],
  ])
    assert.equal(judge([row, result(scanned, [], edits)])[0], expected);
  assert.deepEqual(judge([result([at('a.js', 1, 9)]), old]), ['covered', 'found']);
});

test('要再確認の結果は、以前に検査したファイルをすべて今の版で検査するまで残す', () => {
  const old = result([at('a.js', 1, 9), at('b.js', 1, 9)], [], { changeDigest: 'f'.repeat(64) });
  assert.deepEqual(judge([old, result([at('a.js', 1, 9)])]), ['stale', 'ok']);
  assert.deepEqual(judge([old, result([at('a.js', 1, 9), at('b.js', 1, 9)])]), ['covered', 'ok']);
  assert.deepEqual(judge([{ ...old, scanned: undefined }, result(old.scanned)]), ['stale', 'ok']);
  assert.deepEqual(judge([{ ...old, changeDigest: undefined }]), ['stale']);
  assert.deepEqual(judge([{ ...old, findings: undefined }, result(old.scanned)]), ['stale', 'ok']);
});

test('確認済みは変更案と観点表が変わるまで有効で、対象外の変更案は数えない', () => {
  const old = result([at('a.js', 1, 9)], [finding]);
  const row = { ...old, confirmation: confirmation(change, table) };
  assert.deepEqual(judge([row]), ['confirmed']);
  const moved = { ...change, patch: 'next', digest: digest('next') };
  assert.deepEqual(judge([row], { records: [moved] }), ['stale']);
  const tables = [{ ...table, items: ['permission'] }];
  assert.deepEqual(judge([row], { security: { tables, results: [row] } }), ['stale']);
  const removed = { ...old, confirmation: confirmation(change) };
  assert.deepEqual(judge([], { security: { tables: [], results: [removed] } }), ['confirmed']);
  for (const records of [[], [{ ...change, status: 'superseded' }], [{ ...change, deleted: true }]])
    assert.deepEqual(judge([old], { records }), ['excluded']);
  assert.deepEqual(standings({ id: 'P', records: [] }), []);
  assert.deepEqual(owned({ id: 'P' }, [null, { projectId: 'Q' }, { deletedAt: 1 }, old]), [old]);
});
