import {test} from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { gitRoot } from '../../app/integrations/git.mjs';
import { join } from 'node:path';
import { git, run, setup, launch, planFile, patch } from '../helpers/review.mjs';

test('一時作業先のパスは Git の承認先とネイティブの実パスに一致する',t=>{
  const {repo,aux}=setup(t);
  assert.equal(repo,gitRoot(repo));
  for(const dir of [repo,aux]) assert.equal(dir,realpathSync.native(dir));
});

test('two dependent stages via the dashboard: no write before consent; staged, not committed',async t=>{
  const {repo,aux}=setup(t);
  const p1=patch(aux,repo,'initial\n','step 1\n');
  const head=git(repo,'rev-parse','HEAD');
  run(repo,'start',planFile(aux));
  assert.throws(()=>run(repo,'propose','finish',p1),/次の未適用工程/);
  run(repo,'propose','prepare',p1);
  const ui=await launch(t,repo);
  const get=async()=>await (await ui.request('/api/state')).json();
  let state=await get();
  assert.equal(state.plan.steps[0].status,'proposed');
  assert.equal(state.plan.steps[1].status,'waiting');
  assert.equal(git(repo,'status','--porcelain'),'');
  assert.equal(readFileSync(join(repo,'note.txt'),'utf8'),'initial\n');
  const h=state.plan.steps[0].digest;
  assert.equal((await fetch(new URL('/api/state',ui.url))).status,403);
  assert.equal((await ui.apply('prepare',h,{headers:{Origin:'https://outside.example'}})).status,403);
  assert.equal((await ui.apply('prepare',h,{approved:false})).status,400);
  assert.equal((await ui.apply('prepare','0'.repeat(64))).status,409);
  assert.equal((await ui.apply('prepare',h)).status,200);
  assert.equal(git(repo,'status','--porcelain'),'M  note.txt\n');
  assert.equal(git(repo,'rev-parse','HEAD'),head);
  assert.match((await (await ui.request('/api/diff/staged')).json()).diff,/\+step 1/);
  assert.equal((await (await ui.request('/api/diff/unstaged')).json()).diff,'');
  assert.equal((await ui.apply('prepare',h)).status,409);
  const p2=patch(aux,repo,'step 1\n','step 2\n','next.diff');
  run(repo,'propose','finish',p2);
  state=await get();
  assert.equal(state.plan.steps[0].status,'applied');
  assert.equal((await ui.apply('finish',state.plan.steps[1].digest)).status,200);
  assert.equal(readFileSync(join(repo,'note.txt'),'utf8'),'step 2\n');
  assert.equal(git(repo,'show',':note.txt'),'step 2\n');
  assert.match(await (await ui.request('/api/report')).text(),/明確な理由/);
  assert.match(run(repo,'archive'),/history-/);
  assert.equal((await get()).plan,null);
});
test('does not mutate an already dirty worktree or apply a stale reviewed patch',async t=>{
  const {repo,aux}=setup(t);
  const file=join(repo,'note.txt');
  const pf=planFile(aux);
  const p=patch(aux,repo,'initial\n','step 1\n');
  writeFileSync(file,'some existing edit\n');
  assert.throws(()=>run(repo,'start',pf),/変更のない Git/);
  assert.match(run(repo,'summary'),/note\.txt/);
  writeFileSync(file,'initial\n');
  run(repo,'start',pf);
  run(repo,'propose','prepare',p);
  const ui=await launch(t,repo);
  const h=(await (await ui.request('/api/state')).json()).plan.steps[0].digest;
  writeFileSync(file,'user changed this\n');
  assert.equal((await ui.apply('prepare',h)).status,409);
  assert.equal(readFileSync(file,'utf8'),'user changed this\n');
  assert.equal(git(repo,'show',':note.txt'),'initial\n');
});
test('same-step reproposal invalidates previously displayed digest and rejects non-Git patch',async t=>{
  const {repo,aux}=setup(t);
  const p=patch(aux,repo,'initial\n','step 1\n');
  const p2=patch(aux,repo,'initial\n','replacement\n','replacement.diff');
  run(repo,'start',planFile(aux));
  const bad=join(aux,'bad.diff');writeFileSync(bad,'not a diff');
  assert.throws(()=>run(repo,'propose','prepare',bad),/テキストパッチ/);
  run(repo,'propose','prepare',p);
  const ui=await launch(t,repo);
  const h=(await (await ui.request('/api/state')).json()).plan.steps[0].digest;
  run(repo,'propose','prepare',p2);
  assert.equal((await ui.apply('prepare',h)).status,409);
  assert.equal(readFileSync(join(repo,'note.txt'),'utf8'),'initial\n');
});

test('can archive an unfinished plan only explicitly, without changing source',t=>{
  const {repo,aux}=setup(t);
  run(repo,'start',planFile(aux));
  assert.throws(()=>run(repo,'archive'),/未適用の工程/);
  assert.match(run(repo,'archive','--unfinished'),/history-/);
  assert.equal(git(repo,'status','--porcelain'),'');
  run(repo,'start',planFile(aux));
});

for(const [name,eol,convert] of [
  ['CRLF file','\r\n',false],
  ['CRLF file, patch saved with CRLF','\r\n',true],
  ['LF file, patch saved with CRLF','\n',true]
])test('applies a patch and keeps line endings: '+name,async t=>{
  const {repo,aux}=setup(t);
  const file=join(repo,'note.txt');
  const from=['one','two',''].join(eol),to=['one','TWO',''].join(eol);
  writeFileSync(file,from);
  git(repo,'add','--','note.txt');
  git(repo,'-c','user.name=Test','-c','user.email=test@example.test','commit','-qm','line endings');
  const p=patch(aux,repo,from,to);
  if(convert)writeFileSync(p,readFileSync(p,'utf8').replace(/\n/g,'\r\n'));
  run(repo,'start',planFile(aux));
  run(repo,'propose','prepare',p);
  const ui=await launch(t,repo);
  const h=(await (await ui.request('/api/state')).json()).plan.steps[0].digest;
  assert.equal((await ui.apply('prepare',h)).status,200);
  assert.equal(readFileSync(file,'utf8'),to);
  assert.equal(git(repo,'show',':note.txt'),to);
});

test('continues after the user commits an applied step, before or after the next proposal',async t=>{
  for(const commitFirst of [true,false]){
    const {repo,aux}=setup(t);
    const commit=()=>git(repo,'-c','user.name=Test','-c','user.email=test@example.test','commit','-qm','step 1');
    run(repo,'start',planFile(aux));
    run(repo,'propose','prepare',patch(aux,repo,'initial\n','step 1\n'));
    const ui=await launch(t,repo);
    const digest=async i=>(await (await ui.request('/api/state')).json()).plan.steps[i].digest;
    assert.equal((await ui.apply('prepare',await digest(0))).status,200);
    const next=patch(aux,repo,'step 1\n','step 2\n','next.diff');
    if(commitFirst)commit();
    run(repo,'propose','finish',next);
    if(!commitFirst)commit();
    assert.equal((await ui.apply('finish',await digest(1))).status,200);
    assert.equal(readFileSync(join(repo,'note.txt'),'utf8'),'step 2\n');
    assert.equal(git(repo,'show','HEAD:note.txt'),'step 1\n');
    assert.equal(git(repo,'status','--porcelain'),'M  note.txt\n');
  }
});
