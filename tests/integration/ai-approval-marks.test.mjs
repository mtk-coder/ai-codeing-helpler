import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../../app/core/patch.mjs';
import { selectionConditions } from '../../app/services/testing/current.mjs';
import { prepare, verifyKept } from '../helpers/ai-approval.mjs';

const marks = ['expectedTargets', 'blockedReason', 'lastTest'];

// 以前の版の照合値は、承認の操作が書いた欄も含む。その計算を再現して、更新前に始めた記録を作る。
function downgrade(p, changeId) {
  const change = p.records.find((r) => r.id === changeId);
  const { status, approvals, base, patch, blocks, files, digest: hash, ...conditions } = change;
  assert.equal(status, 'proposed');
  assert.equal(digest(patch), hash);
  assert.ok(marks.some((key) => key in conditions));
  const full = (value) => digest(JSON.stringify(value));
  const range = (b) => b.range.replace(/^@@ -\d+/, '@@ -');
  for (const run of p.inspections) {
    run.targetHash = full(change);
    // 以前の版は、テストと実装の用途に照合用の情報を付けていない。
    if (['test', 'implementation'].includes(run.purpose)) {
      delete run.reviewBasis;
      continue;
    }
    delete run.reviewBasis.notes;
    run.reviewBasis.count = approvals.length;
    run.reviewBasis.conditions = full({
      ...conditions,
      approvals,
      ref: base?.ref,
      digest: hash,
      annotations: blocks
        .map((b) => JSON.stringify([b.file, range(b), b.itemId, b.reason]))
        .sort(),
      totals: files.map((f) => [f.path, [f.added, f.removed]]).sort(),
    });
  }
  const annotations = [...approvals.flatMap((a) => a.blocks), ...blocks]
    .map((b) => JSON.stringify([b.file, range(b), b.reason, b.itemId]))
    .sort();
  for (const row of p.testCases) {
    const design = p.records.find((r) => r.id === row.designId);
    const { content } = p.documents.find((d) => d.id === row.designId);
    const proposal = { ...change, digest: approvals[0]?.digest ?? hash };
    for (const key of ['status', 'approvals', 'patch', 'blocks', 'files', 'base'])
      delete proposal[key];
    row.sourceHash = full([change, design, content]);
    row.approvalHash = full([{ ...proposal, annotations }, design, content]);
  }
}

test('部分承認の後に以前の版で始めた記録も、更新後と次の承認の後まで維持する', async (t) => {
  const f = await prepare(t);
  assert.equal((await f.approve()).status, 200);
  assert.ok(f.current().expectedTargets);
  await f.record();
  const { inspections, testCases } = f.app.project();
  f.edit((p) => downgrade(p, f.change.id));
  const old = f.app.project();
  assert.notEqual(old.inspections[0].targetHash, inspections[0].targetHash);
  assert.notEqual(old.testCases[0].approvalHash, testCases[0].approvalHash);
  verifyKept(f, '更新の直後');
  // 更新前の記録でも、内容が変われば古くする。
  f.edit((p) => void (p.records.find((r) => r.id === f.change.id).targetVersion = 'other'));
  assert.ok(f.stale().every(Boolean));
  f.edit((p) => Object.assign(p, structuredClone(old)));
  assert.equal((await f.approve()).status, 200);
  verifyKept(f, '2回目の承認');
  assert.equal((await f.approve()).body.status, 'applied');
  verifyKept(f, '最後の承認');
});

test('承認を止めた理由と直前の試験結果が付いても外れても、確認とテストの結果を維持する', async (t) => {
  const f = await prepare(t);
  await f.record();
  // 実装チャットの変更案は根拠の照合で先に止まるため、ほかの経路で付いた理由を置く。
  f.edit((p) => {
    p.records.find((r) => r.id === f.change.id).blockedReason = '承認を止めた理由';
  });
  verifyKept(f, '停止した後');
  // 止まっている間に以前の版で始めた記録も、承認で理由が消えた後まで維持する。
  await f.record();
  f.edit((p) => downgrade(p, f.change.id));
  verifyKept(f, '以前の版の記録');
  assert.equal((await f.approve()).status, 200);
  assert.equal(f.current().blockedReason, undefined);
  verifyKept(f, '理由が消えた後');
  // 実行環境での試験の失敗が付けた欄。失敗そのものは、確認やテストとは別の根拠として残る。
  f.edit((p) => {
    const change = p.records.find((r) => r.id === f.change.id);
    change.lastTest = {
      status: 'failed',
      basis: 'runner',
      details: ['失敗'],
      patchDigest: 'part',
      targets: change.expectedTargets,
    };
    change.lastTest.conditions = selectionConditions(p, change, change.lastTest);
  });
  const rows = f.stale();
  assert.ok(rows.length === 10 && rows.every((x) => x === false));
});
