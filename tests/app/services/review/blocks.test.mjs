import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describe, partition } from '../../../../app/services/review/blocks.mjs';

const patch =
  'diff --git a/a b/a\nindex 123..456 100644\n--- a/a\n+++ b/a\n@@ -1 +1,2 @@\n a\n+b\n@@ -11,2 +12 @@\n-c\n d\n';
test('rebase either side of a split and keep its reason', () => {
  const blocks = describe(patch, ['追加', '削除']);
  const first = partition(patch, blocks, [blocks[0].id]);
  assert.match(first.pending, /@@ -12,2 \+12 @@/);
  assert.deepEqual(first.reasons, ['削除']);
  assert.doesNotMatch(first.accepted, /index |-c/);
  const second = partition(patch, blocks, [blocks[1].id]);
  assert.match(second.accepted, /@@ -11,2 \+11 @@/);
  assert.equal(
    partition(
      patch,
      blocks,
      blocks.map((b) => b.id),
    ).accepted,
    patch,
  );
  for (const ids of [[], ['bad'], [blocks[0].id, blocks[0].id]])
    assert.throws(() => partition(patch, blocks, ids), /不正/);
  assert.throws(() => describe(patch, ['不足']), /必要件数/);
  assert.throws(() => partition(patch + ' ', blocks, [blocks[0].id]), /変更済み/);
});
test('file metadata stays attached to all hunks', () => {
  const mode = patch.replace('index', 'old mode 100644\nnew mode 100755\nindex');
  const blocks = describe(mode, ['実行可能にする']);
  assert.equal(partition(mode, blocks, [blocks[0].id]).accepted, mode);
});
