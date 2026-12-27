import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { MAX_PATCH } from '../../../../app/core/patch.mjs';
import { reviewState, reviewDiff, summary } from '../../../../app/services/review/summary.mjs';
import { context } from '../../../../app/integrations/git.mjs';
import { setup, git } from '../../../helpers/review.mjs';

test('summary separates staged and unstaged edits in the same file without a plan', t => {
  const {repo,file}=setup(t);
  const c=context(repo);
  writeFileSync(file,'first\n');
  git(repo,'add','note.txt');
  writeFileSync(file,'second\n');
  const result=reviewState(c);
  assert.equal(result.plan,null);
  assert.equal(result.summary.status,'MM note.txt');
  assert.match(reviewDiff(c,true).diff,/-initial\n\+first/);
  assert.match(reviewDiff(c,false).diff,/-first\n\+second/);
  assert.match(summary(c),/### ステージ済み[^#]+note\.txt[^#]+### 未ステージ[^#]+note\.txt/);
});

test('reviewDiff returns the beginning of a diff larger than the Git output limit', t => {
  const {repo,file}=setup(t);
  writeFileSync(file,('あ'.repeat(30)+'\n').repeat(100000));
  const {diff,truncated}=reviewDiff(context(repo),false);
  assert.equal(truncated,true);
  assert.match(diff,/^diff --git /);
  const size=Buffer.byteLength(diff);
  assert.ok(size<=MAX_PATCH&&size>MAX_PATCH-3);
  assert.ok(!diff.includes('\uFFFD'));
});
