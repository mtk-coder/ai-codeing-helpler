import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { apply } from '../../../../app/services/review/apply.mjs';
import { propose } from '../../../../app/services/review/propose.mjs';
import { start } from '../../../../app/services/review/start.mjs';
import { context } from '../../../../app/integrations/git.mjs';
import { state, save } from '../../../../app/storage/state.mjs';
import { setup, planFile, patch, git } from '../../../helpers/review.mjs';

function pending(t) {
  const {repo,aux,file}=setup(t);
  const c=context(repo);
  start(c,planFile(aux));
  const hash=propose(c,'prepare',patch(aux,repo,'initial\n','updated\n'));
  return {c,repo,file,hash};
}

test('apply stages the approved change once without committing', t => {
  const {c,repo,file,hash}=pending(t);
  const head=git(repo,'rev-parse','HEAD');
  assert.equal(apply(c,'prepare',hash,{activeProjectId:null,gitRoot:c.root,selectionRevision:0}),'prepare');
  assert.equal(readFileSync(file,'utf8'),'updated\n');
  assert.equal(git(repo,'show',':note.txt'),'updated\n');
  assert.equal(git(repo,'rev-parse','HEAD'),head);
  assert.equal(state(c).steps[0].status,'applied');
  assert.throws(() => apply(c,'prepare',hash,{activeProjectId:null,gitRoot:c.root,selectionRevision:0}), /適用済み/);
});

test('apply refuses a different step or modified patch even when the stored digest matches', t => {
  const {c,repo,hash}=pending(t);
  assert.throws(() => apply(c,'finish',hash,{activeProjectId:null,gitRoot:c.root,selectionRevision:0}), /変更済み/);
  const plan=state(c);
  plan.steps[0].patch=plan.steps[0].patch.replace('+updated','+replaced');
  save(c,plan);
  assert.throws(() => apply(c,'prepare',hash,{activeProjectId:null,gitRoot:c.root,selectionRevision:0}), /変更済み/);
  assert.equal(git(repo,'status','--porcelain'),'');
  assert.equal(state(c).steps[0].status,'proposed');
});
