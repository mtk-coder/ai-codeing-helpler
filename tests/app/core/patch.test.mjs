import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, MAX_PATCH, normalizePatch } from '../../../app/core/patch.mjs';

const diff = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\r\n+new\r\n';

test('normalizePatch preserves file line endings and removes CRLF conversion of the full patch', () => {
  assert.equal(normalizePatch(Buffer.from(diff)), diff);
  assert.equal(normalizePatch(Buffer.from(diff.replaceAll('\n','\r\n'))), diff);
});

test('normalizePatch enforces the size limit in bytes and rejects unsafe formats', () => {
  assert.equal(normalizePatch(Buffer.from(diff.padEnd(MAX_PATCH))).length, MAX_PATCH);
  assert.throws(() => normalizePatch(Buffer.from(diff.padEnd(MAX_PATCH)+'x')), /512 KiB/);
  assert.throws(() => normalizePatch(Buffer.from([0xff])), /UTF-8 ではありません/);
  for (const extra of ['\0','GIT binary patch','new file mode 120000','old mode 160000']) {
    assert.throws(() => normalizePatch(Buffer.from(diff+extra)), /テキストパッチ/);
  }
});

test('digest identifies the exact patch content', () => {
  assert.match(digest(diff), /^[0-9a-f]{64}$/);
  assert.equal(digest(diff), digest(Buffer.from(diff)));
  assert.notEqual(digest(diff), digest(diff.replace('new','other')));
});
