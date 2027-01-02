import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { apply } from '../../../../app/services/review/apply.mjs';
import { propose } from '../../../../app/services/review/propose.mjs';
import { saveName } from '../../../../app/services/projects/signoffs.mjs';
import { repositorySummary, reviewState } from '../../../../app/services/review/summary.mjs';
import { updateProjects } from '../../../../app/storage/projects.mjs';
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

test('工程の承認に日時と名前を分けて残し、工程の内容とサマリーには名前を入れない', t => {
  const {c,hash}=pending(t);
  const target={activeProjectId:null,gitRoot:c.root,selectionRevision:0};
  updateProjects(c,db=>void saveName(db,'記録者'));
  apply(c,'prepare',hash,target);
  const plan=state(c);
  assert.deepEqual(plan.signoffs,{prepare:{at:plan.steps[0].appliedAt,name:'記録者'}});
  assert.ok(!JSON.stringify(plan.steps).includes('記録者'));
  assert.ok(!repositorySummary(c).includes('記録者'));
  assert.equal(reviewState(c).signer,'記録者');
});
