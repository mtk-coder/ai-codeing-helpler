import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../../../../app/core/patch.mjs';
import { inspectionContext, needsRecheck } from '../../../../app/services/security/recheck.mjs';

const file = 'diff --git a/a.js b/a.js';
const header = file + '\n--- a/a.js\n+++ b/a.js\n';
const patch = header + '@@ -1 +1,2 @@\n a\n+b\n@@ -20 +21 @@\n-x\n+y\n';
const pending = header + '@@ -21 +21 @@\n-x\n+y\n';
const table = { id: 'T', items: ['permission'] };
const change = {
  id: 'CHANGE-A',
  status: 'proposed',
  specIds: ['SPEC-A'],
  patch,
  digest: digest(patch),
  approvals: [],
  instruction: { policy: { maxLines: 4 } },
  checklist: { id: 'C', items: ['check'] },
};
const saved = {
  table,
  specIds: change.specIds,
  changeDigest: change.digest,
  context: inspectionContext(change),
};
const approval = {
  changeId: change.id,
  digest: change.digest,
  blocks: [{ file, range: '@@ -1 +1,2 @@' }],
};
const partial = { ...change, patch: pending, digest: digest(pending), approvals: [approval] };

test('部分承認で残る差分の入力位置がずれても、承認分だけが取り除かれていれば維持する', () => {
  assert.equal(needsRecheck(saved, partial, table), false);
  const final = {
    changeId: change.id,
    digest: partial.digest,
    blocks: [{ file, range: '@@ -21 +21 @@' }],
  };
  const applied = { ...partial, status: 'applied', approvals: [approval, final] };
  assert.equal(needsRecheck(saved, applied, table), false);
  const during = { ...saved, changeDigest: partial.digest, context: inspectionContext(partial) };
  assert.equal(needsRecheck(during, applied, table), false);
  assert.equal(needsRecheck(saved, { ...applied, status: 'superseded' }, table), true);
  assert.equal(needsRecheck(saved, { ...partial, approvals: [] }, table), true);
  const altered = pending.replace('+y', '+z');
  assert.equal(
    needsRecheck(saved, { ...partial, patch: altered, digest: digest(altered) }, table),
    true,
  );
  assert.equal(needsRecheck(saved, { ...partial, patch: altered }, table), true);
  assert.equal(
    needsRecheck(saved, { ...partial, approvals: [{ ...approval, changeId: 'CHANGE-B' }] }, table),
    true,
  );
});

test('同一差分でも失効・検査項目・仕様・規約・実装観点の変更は再確認する', () => {
  for (const edits of [
    { status: 'superseded' },
    { status: 'expired' },
    { specIds: [] },
    { instruction: { policy: { maxLines: 3 } } },
    { checklist: { id: 'C', items: ['other'] } },
  ]) {
    assert.equal(needsRecheck(saved, { ...change, ...edits }, table), true);
  }
  assert.equal(needsRecheck(saved, change, { ...table, items: ['secretLog'] }), true);
  assert.equal(needsRecheck(saved, change, { ...table, name: '表示名' }), false);
  assert.equal(needsRecheck(saved, undefined, table), true);
});

test('旧形式は同一 digest を比較し、部分承認の根拠が足りなければ再確認する', () => {
  const legacy = { ...saved, context: undefined };
  assert.equal(needsRecheck(legacy, { ...change, status: undefined }, table), false);
  assert.equal(needsRecheck(legacy, { ...change, status: 'applied' }, table), false);
  assert.equal(needsRecheck(legacy, partial, table), true);
  assert.equal(needsRecheck({ ...legacy, changeDigest: undefined }, change, table), true);
});
