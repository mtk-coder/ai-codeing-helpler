import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { propose } from '../../../../app/services/review/propose.mjs';
import { start } from '../../../../app/services/review/start.mjs';
import { context } from '../../../../app/integrations/git.mjs';
import { state } from '../../../../app/storage/state.mjs';
import { setup, planFile, patch, git } from '../../../helpers/review.mjs';

test('propose records only the next step and leaves the worktree and index untouched', t => {
  const {repo,aux}=setup(t);
  const c=context(repo);
  const path=patch(aux,repo,'initial\n','updated\n');
  assert.throws(() => propose(c,'prepare',path), /先に start/);
  start(c,planFile(aux));
  assert.throws(() => propose(c,'finish',path), /次の未適用工程/);
  const hash=propose(c,'prepare',path);
  const [first,second]=state(c).steps;
  assert.equal(first.digest,hash);
  assert.equal(first.patch,readFileSync(path,'utf8'));
  assert.equal(first.status,'proposed');
  assert.equal(second.status,'waiting');
  assert.equal(git(repo,'status','--porcelain'),'');
});
