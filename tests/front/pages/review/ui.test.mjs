import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import { frontPage, root } from '../../../helpers/front.mjs';

const reviewPage = (t) => frontPage(t, readFileSync(new URL('pages/review/review.html', root), 'utf8'));

test('review page keeps approval disabled when there is no proposal', async t=>{
  const {document}=reviewPage(t).window;
  t.mock.method(globalThis,'fetch',async()=>Response.json({plan:null,summary:{}}));
  await import(new URL('pages/review/ui.js',root));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(document.querySelector('#projects').getAttribute('href'),'/projects#sample');
  assert.match(document.querySelector('#title').textContent,/まだ計画/);
  assert.equal(document.querySelector('#review').hidden,true);
  assert.equal(document.querySelector('#apply').disabled,true);
});

function implementationPage(t){
  const dom=reviewPage(t);
  const report=file=>({id:file,root:'/repo',direct:[{file,symbols:[]}],features:[],documents:[],tests:[],edges:[],reasons:[]});
  const impact=report('a.js');
  const change={taskId:'task',status:'proposed',impact,patch:'diff',instruction:{},checklist:{},approvals:[],blocks:[]};
  const data={projectId:'PROJECT-1',gitRoot:'/repo',selectionRevision:0,tasks:[{id:'task',blockedBy:[]}],instructions:[],checklists:[],impacts:{task:impact},changes:[change]};
  const get=id=>dom.window.document.getElementById(id);
  const nav=get('app-nav');
  function notify(projectState,activeProjectId=''){
    Object.assign(nav.dataset,{projectState,activeProjectId});
    nav.dispatchEvent(new dom.window.CustomEvent('ach:project-state',{bubbles:true}));
  }
  notify('ready',data.projectId);
  return {root,data,report,get,notify};
}

test('保存結果のファイル境界で差分と承認欄を分け、件数不一致なら承認を止める',async t=>{
  const {root,data,get}=implementationPage(t);
  const change=data.changes[0];
  const files=['a.js','b.js'];
  change.resultId='RESULT-1';
  change.checklist.items=[{id:'item',text:'確認'}];
  change.patch=files.map(f=>'diff --git a/'+f+' b/'+f+'\n--- a/'+f+'\n+++ b/'+f+'\n@@ -1 +1 @@\n-old\n+new\n').join('');
  change.blocks=files.map(file=>({id:file,file,range:'@@ -1 +1 @@',itemId:'item',reason:'更新 '+file}));
  t.mock.method(globalThis,'fetch',async path=>Response.json(
    path==='/api/projects'?{activeProjectId:data.projectId,gitRoot:'/repo'}:path==='/api/implementation'?data:{activeProjectId:data.projectId,gitRoot:'/repo',plan:null,summary:{}}
  ));
  await import(new URL('pages/review/ui.js?results',root));
  await new Promise(resolve=>setImmediate(resolve));
  const panel=get('ai-review');
  const diffs=[...panel.querySelectorAll('.diff')];
  assert.equal(diffs.length,2);
  for(const [index,diff] of diffs.entries()){
    assert.ok(diff.textContent.startsWith('diff --git a/'+files[index]));
    assert.ok(!diff.textContent.includes(files[1-index]));
    assert.ok(diff.nextElementSibling.textContent.endsWith('更新 '+files[index]));
  }
  change.blocks.pop();
  await get('load-project').onclick();
  assert.match(panel.textContent,/件数が一致しません/);
  assert.equal(panel.querySelector('input,button'),null);
});

test('blocked tasks show predecessor IDs and reanalysis removes stale approval controls',async t=>{
  const {root,data,report,get}=implementationPage(t);
  t.mock.method(globalThis,'fetch',async path=>Response.json(
    path==='/api/projects'?{activeProjectId:data.projectId,gitRoot:'/repo'}:path==='/api/implementation'?data:path.endsWith('/impact')?report('b.js'):{activeProjectId:data.projectId,gitRoot:'/repo',plan:null,summary:{}}
  ));
  await import(new URL('pages/review/ui.js?impact',root));
  await new Promise(resolve=>setImmediate(resolve));
  data.tasks[0].blockedBy=['TASK-early','TASK-next'];
  await get('load-project').onclick();
  assert.match(get('ai-review').textContent,/TASK-early.*TASK-next/);
  assert.equal(get('ai-review').querySelector('button'),null);
  data.tasks[0].blockedBy=[];
  await get('load-project').onclick();
  assert.ok(get('ai-review').querySelector('button'));
  get('targets').value='b.js';
  await get('analyze').onclick();
  assert.match(get('impact').textContent,/b\.js/);
  assert.match(get('ai-review').textContent,/a\.js/);
  assert.match(get('ai-review').textContent,/再提案/);
  assert.equal(get('ai-review').querySelector('button'),null);
});

for(const fails of [false,true])test('409 locks approval until fresh dependencies are available, reload fails: '+fails,async t=>{
  const {root,data,get}=implementationPage(t);
  data.projectId='PROJECT-1';
  data.tasks[0].blockedBy=[];
  data.tasks.unshift({id:'other',blockedBy:[]});
  const change=data.changes[0];
  Object.assign(change,{id:'CHANGE-1',digest:'abc',blocks:[{id:'block',file:'a.js',itemId:'item',reason:'変更'}],
    checklist:{items:[{id:'item',text:'確認'}]}});
  const reload=Promise.withResolvers();
  let reads=0,attempts=0,controlsAtReload;
  t.mock.method(globalThis,'fetch',async path=>{
    if(path==='/api/projects')return Response.json({activeProjectId:data.projectId,gitRoot:'/repo'});
    if(path==='/api/implementation'){
      reads++;
      if(reads===2){
        controlsAtReload=panel.querySelectorAll('button,input').length;
        return reload.promise;
      }
      return Response.json(data);
    }
    if(path.endsWith('/apply')){
      attempts++;
      return attempts===1?Response.json({error:'先行作業が未完了です'},{status:409})
        :Response.json({...change,status:'applied'});
    }
    return Response.json({activeProjectId:data.projectId,gitRoot:'/repo',plan:null,summary:{}});
  });
  await import(new URL('pages/review/ui.js?conflict='+fails,root));
  const panel=get('ai-review');
  await new Promise(resolve=>setImmediate(resolve));
  get('task').value='task';
  get('task').onchange();
  const button=panel.querySelector('button');
  const input=panel.querySelector('input');
  input.click();
  assert.equal(button.disabled,false);
  const applying=button.onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(button.disabled,true);
  assert.equal(reads,2);
  assert.equal(controlsAtReload,0);
  assert.equal(panel.querySelector('button'),null);
  get('task').onchange();
  assert.equal(panel.querySelector('button'),null);
  input.click();
  button.click();
  assert.equal(attempts,1);
  data.tasks[1].blockedBy=['TASK-returned'];
  if(fails)reload.reject(new Error('オフライン'));
  else reload.resolve(Response.json(data));
  await applying;
  if(fails)assert.match(get('impl-message').textContent,/再読込/);
  else assert.match(panel.textContent,/TASK-returned/);
  get('task').onchange();
  assert.equal(panel.querySelector('button'),null);
  assert.equal(attempts,1);
  data.tasks[1].blockedBy=[];
  await get('load-project').onclick();
  assert.equal(get('task').value,'task');
  const fresh=panel.querySelector('button');
  assert.equal(fresh.disabled,true);
  panel.querySelector('input').click();
  assert.equal(fresh.disabled,false);
  await fresh.onclick();
  assert.equal(attempts,2);
  assert.match(get('impl-message').textContent,/すべて適用/);
});

test('実装承認の応答喪失時に再送せず適用履歴とGit状態を更新する',async t=>{
  const {root,data,get}=implementationPage(t);
  const change=data.changes[0];
  Object.assign(change,{id:'CHANGE-1',digest:'abc',blocks:[{id:'block',file:'a.js',itemId:'item',reason:'変更'}],
    checklist:{items:[{id:'item',text:'確認'}]}});
  let attempts=0;
  t.mock.method(globalThis,'fetch',async path=>{
    if(path==='/api/projects')return Response.json({activeProjectId:data.projectId,gitRoot:'/repo'});
    if(path==='/api/implementation')return Response.json(data);
    if(path.endsWith('/apply')){
      attempts++;
      change.status='applied';
      change.approvals.push({appliedAt:'now',blocks:change.blocks});
      throw new TypeError('通信断');
    }
    return Response.json({activeProjectId:data.projectId,gitRoot:'/repo',plan:null,summary:{staged:attempts?'a.js':''}});
  });
  await import(new URL('pages/review/ui.js?lost',root));
  await new Promise(resolve=>setImmediate(resolve));
  const panel=get('ai-review');
  panel.querySelector('input').click();
  await panel.querySelector('button').onclick();
  assert.equal(attempts,1);
  assert.equal(panel.querySelector('button'),null);
  assert.match(panel.textContent,/適用済み/);
  assert.equal(get('staged').textContent,'a.js');
});

for(const lost of [true,false])test('部分承認後はGit状態の復旧と再選択まで承認不可、応答喪失: '+lost,async t=>{
  const {root,data,get}=implementationPage(t);
  const change=data.changes[0];
  const blocks=['first','last'].map(id=>({id,file:'a.js',itemId:'item',reason:id}));
  Object.assign(change,{id:'CHANGE-1',digest:'abc',blocks,checklist:{items:[{id:'item',text:'確認'}]}});
  const sent=[];
  let offline=false;
  t.mock.method(globalThis,'fetch',async (path,options)=>{
    if(path==='/api/projects')return Response.json({activeProjectId:data.projectId,gitRoot:'/repo'});
    if(path==='/api/implementation')return Response.json(data);
    if(path.endsWith('/apply')){
      const {blockIds}=JSON.parse(options.body);
      sent.push(blockIds);
      change.approvals.push({appliedAt:'now',blocks:[change.blocks[0]]});
      if(sent.length===1){
        change.blocks=blocks.slice(1);
        change.digest='def';
        offline=true;
        if(lost)throw new TypeError('応答喪失');
      }else change.status='applied';
      return Response.json(change);
    }
    if(offline)throw new TypeError('Git取得失敗');
    return Response.json({activeProjectId:data.projectId,gitRoot:'/repo',plan:null,summary:{staged:sent.length?'a.js':''}});
  });
  await import(new URL('pages/review/ui.js?partial='+lost,root));
  const panel=get('ai-review');
  await new Promise(resolve=>setImmediate(resolve));
  panel.querySelector('input').click();
  const old=panel.querySelector('button');
  await old.onclick();
  assert.equal(get('staged').textContent,'未確認');
  assert.match(get('impl-message').textContent,/未確認/);
  get('task').onchange();
  assert.equal(panel.querySelector('button'),null);
  await get('load-project').onclick();
  assert.equal(panel.querySelector('button'),null);
  assert.deepEqual(sent,[['first']]);
  offline=false;
  await get('load-project').onclick();
  assert.equal(get('staged').textContent,'a.js');
  assert.equal(panel.querySelector('input').checked,false);
  assert.equal(panel.querySelector('button').disabled,true);
  old.click();
  panel.querySelector('input').click();
  await panel.querySelector('button').onclick();
  assert.deepEqual(sent,[['first'],['last']]);
});

test('未選択、プロジェクト切替、タスクなし、再読込失敗時に旧入力や承認操作を残さない',async t=>{
  const {root,data,get,notify}=implementationPage(t);
  notify('ready');
  let active=null;
  t.mock.method(globalThis,'fetch',async path=>{
    if(path==='/api/projects')return Response.json({activeProjectId:active?.projectId,gitRoot:'/repo'});
    if(path==='/api/state')return Response.json({activeProjectId:active?.projectId,gitRoot:'/repo',plan:null,summary:{}});
    assert.equal(path,'/api/implementation');
    if(!active)return Response.json({error:'プロジェクトを選択してください。'},{status:409});
    return Response.json(active);
  });
  await import(new URL('pages/review/ui.js?switch',root));
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(get('impl-message').textContent,/選択してください/);
  assert.equal(get('impl-work').hidden,true);
  active={...data,projectId:'A',name:'初期'};
  notify('ready','A');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(get('propose-ai').disabled,true);
  assert.match(get('missing').textContent,/AI 指示.*観点表/);
  get('targets').value='old.js';
  get('reasons').value='旧理由';
  notify('loading');
  assert.equal(get('impl-work').hidden,true);
  assert.equal(get('ai-review').childElementCount,0);
  notify('ready','A');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(get('targets').value,'old.js');
  assert.equal(get('reasons').value,'旧理由');
  notify('switching');
  assert.equal(get('targets').value+get('reasons').value,'');
  active={...data,projectId:'B',name:'次',tasks:[],changes:[]};
  notify('ready','B');
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(get('project-name').textContent,/次/);
  assert.match(get('impl-message').textContent,/タスクがありません/);
  assert.equal(get('impl-work').hidden,true);
  assert.equal(get('targets').value+get('reasons').value,'');
  assert.equal(get('ai-review').querySelector('button'),null);
  active=null;
  await get('load-project').onclick();
  assert.equal(get('project-name').textContent,'');
  assert.equal(get('ai-review').textContent,'');
});

test('切替中、切替失敗、旧読込の遅延完了、通知なしの対象不一致では承認を送信しない',async t=>{
  const {root,data,get,notify}=implementationPage(t);
  Object.assign(data.changes[0],{blocks:[{id:'b',file:'a.js',itemId:'i'}],checklist:{items:[{id:'i',text:'確認'}]}});
  let posts=0,hold;
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    if(path==='/api/projects')return Response.json({activeProjectId:data.projectId,gitRoot:'/repo'});
    if(options.method==='POST')posts++;
    if(path==='/api/implementation')return hold?.promise??Response.json(data);
    return Response.json({activeProjectId:data.projectId,gitRoot:'/repo',plan:null,summary:{}});
  });
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  await import(new URL('pages/review/ui.js?lock',root));
  await tick();
  const panel=get('ai-review');
  panel.querySelector('input').click();
  const old=panel.querySelector('button');
  assert.equal(old.disabled,false);
  notify('switching');
  assert.equal(panel.childElementCount,0);
  old.click();
  notify('error');
  await get('load-project').onclick();
  assert.equal(panel.childElementCount,0);
  hold=Promise.withResolvers();
  notify('ready',data.projectId);
  notify('switching');
  notify('error');
  hold.resolve(Response.json(data));
  await tick();
  assert.equal(panel.childElementCount,0);
  hold=null;
  for(const id of ['PROJECT-2','',undefined]){
    notify('ready',data.projectId);
    await tick();
    assert.equal(panel.querySelector('input').checked,false);
    panel.querySelector('input').click();
    if(id===undefined)delete get('app-nav').dataset.projectState;
    else get('app-nav').dataset.activeProjectId=id;
    await panel.querySelector('button').onclick();
    assert.equal(panel.childElementCount,0);
  }
  assert.equal(posts,0);
});

test('承認前の照合中に切替が始まった場合と、別タブで切替後に復帰した場合は旧対象を停止',async t=>{
  const {root,data,get,notify}=implementationPage(t);
  Object.assign(data.changes[0],{blocks:[{id:'b',file:'a.js',itemId:'i'}],checklist:{items:[{id:'i',text:'確認'}]}});
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  let activeProjectId=data.projectId,hold,posts=0,resyncs=0;
  const {document}=globalThis;
  document.addEventListener('ach:project-resync',()=>resyncs++);
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    if(options.method==='POST')posts++;
    if(path==='/api/projects'){
      assert.equal(options.cache,'no-store');
      assert.equal(options.headers.Authorization,'Bearer sample');
      return hold?.promise??Response.json({activeProjectId,gitRoot:'/repo'});
    }
    if(path==='/api/implementation')return Response.json(data);
    return Response.json({activeProjectId:data.projectId,gitRoot:'/repo',plan:null,summary:{}});
  });
  await import(new URL('pages/review/ui.js?preflight',root));
  await tick();
  const panel=get('ai-review');
  hold=Promise.withResolvers();
  panel.querySelector('input').click();
  const sending=panel.querySelector('button').onclick();
  await tick();
  notify('switching');
  hold.resolve(Response.json({activeProjectId,gitRoot:'/repo'}));
  await sending;
  assert.equal(panel.childElementCount,0);
  assert.equal(resyncs,0);
  hold=null;
  notify('ready',activeProjectId);
  await tick();
  panel.querySelector('input').click();
  activeProjectId='PROJECT-2';
  document.defaultView.dispatchEvent(new document.defaultView.Event('focus'));
  await tick();
  assert.equal(panel.childElementCount,0);
  assert.equal(resyncs,1);
  await get('load-project').onclick();
  assert.equal(panel.childElementCount,0);
  assert.equal(resyncs,1);
  assert.equal(posts,0);
});

test('proposed diff treats file headers and code lines differently', async t=>{
  const dom=reviewPage(t);
  const name=String.raw`\350\250\255\345\256\232.txt`;
  const patch=[`diff --git "a/${name}" "b/${name}"`,`--- "a/${name}"`,`+++ "b/${name}"`,
    '@@ -1,2 +1,2 @@','-old',`+${name}`,'--- SQL comment','+++ counter',''].join('\n');
  const step={id:'one',title:'一',perspective:'観点',reason:'理由',verify:'確認',position:1,
    status:'proposed',patch,stat:' 設定.txt | 2 +-',digest:'0'.repeat(64)};
  t.mock.method(globalThis,'fetch',async()=>Response.json({plan:{title:'計画',steps:[step]},summary:{}}));
  await import(new URL('pages/review/ui.js?japanese-path',root));
  await new Promise(resolve=>setImmediate(resolve));
  dom.window.location.hash='';
  await import(new URL('pages/review/ui.js?without-fragment',root));
  // 再初期化によるプロジェクトと Git 状態の読込が終わってから DOM を破棄する。
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(dom.window.document.querySelector('#projects').getAttribute('href'),'/projects');
  const shown=dom.window.document.querySelector('#proposal .diff').textContent.split('\n');
  assert.equal(shown[0],'diff --git "a/設定.txt" "b/設定.txt"');
  assert.equal(shown[2],'+++ "b/設定.txt"');
  assert.equal(shown[5],'+'+name);
  const types=[...dom.window.document.querySelectorAll('#proposal .diff span')].map(node=>node.className);
  assert.deepEqual(types,['','meta','meta','meta','remove','add','remove','add']);
});

for(const query of ['taskId=%74ask','taskId=other-project','taskId=','taskId=task&taskId=other'])
test('タスクのリンクは現在の案件にある単一のIDだけを選び、送信しない '+query,async t=>{
  const {root,data,get}=implementationPage(t);
  globalThis.document.defaultView.history.replaceState(null,'','/?'+query+'#sample');
  data.tasks.unshift({id:'other',blockedBy:[]});
  const calls=[];
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    calls.push([path,options.method]);
    return Response.json(path==='/api/implementation'?data:
      {activeProjectId:data.projectId,gitRoot:'/repo',plan:null,summary:{}});
  });
  await import(new URL('pages/review/ui.js?'+query,root));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(globalThis.location.hash,'#sample');
  assert.ok(calls.every(([path,method])=>!path.includes('sample')&&method!=='POST'));
  const valid=query==='taskId=%74ask';
  assert.equal(get('task').value,valid?'task':'');
  assert.equal(get('task-work').hidden,!valid);
  if(!valid){
    assert.match(get('task-note').textContent,/選び直して/);
    assert.equal(get('ai-review').childElementCount,0);
    get('task').value='task';
    get('task').onchange();
    assert.equal(get('task-work').hidden,false);
  }
});

test('Git ルートが未確認・不一致なら承認操作を停止し送信しない',async t=>{
  const {root,data,get}=implementationPage(t);
  const change=data.changes[0];
  Object.assign(change,{blocks:[{id:'b',file:'a.js',itemId:'i'}],checklist:{items:[{id:'i',text:'確認'}]}});
  const requests=[];
  let gitRoot=null;
  t.mock.method(globalThis,'fetch',async(path,opts)=>{
    if(opts.method==='POST')requests.push(JSON.parse(opts.body));
    if(path==='/api/projects')return Response.json({activeProjectId:data.projectId,gitRoot});
    if(path==='/api/implementation')return Response.json(data);
    return Response.json({activeProjectId:data.projectId,gitRoot:'/repo',plan:null,summary:{}});
  });
  await import(new URL('pages/review/ui.js?git-root',root));
  await new Promise(resolve=>setImmediate(resolve));
  const panel=get('ai-review');
  assert.equal(get('impl-work').hidden,true);
  assert.match(get('impl-message').textContent,/Git.*未確認/);
  gitRoot='/repo';
  for(const invalid of [{gitRoot:'/other'},{selectionRevision:undefined},{selectionRevision:'0'},{selectionRevision:-1}]){
    Object.assign(data,{gitRoot,selectionRevision:0},invalid);
    await get('load-project').onclick();
    assert.equal(get('impl-work').hidden,true);
    assert.match(get('impl-message').textContent,/Git.*未確認/);
  }
  Object.assign(data,{gitRoot,selectionRevision:0});
  change.impact.root='/old';
  await get('load-project').onclick();
  assert.match(panel.textContent,/再分析/);
  assert.equal(panel.querySelector('button'),null);
  change.impact.root='/repo';
  await get('load-project').onclick();
  assert.match(panel.textContent,/承認先.*\/repo/);
  panel.querySelector('input').click();
  gitRoot='/new';
  await panel.querySelector('button').onclick();
  assert.equal(get('impl-work').hidden,true);
  assert.equal(panel.childElementCount,0);
  assert.deepEqual(requests,[]);
});

test('用途と案件が一致する紐付けだけ使い、今回の手動指定は復帰時も別の表に置換しない',async t=>{
  const {root,data,get,notify}=implementationPage(t);
  data.checklists=['a','b'].map(id=>({id,title:id,items:[{id,text:id}]}));
  const link={taskId:'task',purpose:'implementation',source:'auto',checklistId:'b',reason:'案件の既定',settingsUrl:'https://example.invalid/'};
  const inspection={projectId:data.projectId,taskChecklists:[{...link,purpose:'review',checklistId:'a'},link]};
  t.mock.method(globalThis,'fetch',async path=>Response.json(path.startsWith('/api/inspection?')?inspection:
    path==='/api/implementation'?data:{activeProjectId:data.projectId,gitRoot:'/repo',plan:null,summary:{}}));
  await import(new URL('pages/review/ui.js?links',root));
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  await tick();
  assert.equal(get('checklist').value,'b');
  assert.equal(get('settings-link').getAttribute('href'),'/inspection?taskId=task&purpose=implementation&projectId=PROJECT-1&view=tables#sample');
  get('checklist').value='a';
  get('checklist').onchange();
  const resume=async()=>{notify('loading');notify('ready',data.projectId);await tick();};
  await resume();
  assert.equal(get('item').value,'a');
  data.checklists.shift();
  await resume();
  assert.equal(get('checklist').value,'');
  assert.match(get('checklist-note').textContent,/選び直して/);
  inspection.projectId='other';
  await get('load-project').onclick();
  assert.equal(get('checklist').value,'');
  assert.equal(get('propose-ai').disabled,true);
  assert.match(get('manual-note').textContent,/差分.*理由/);
});

test('窓に戻って外れた AI 結果だけを案内し、選び直し・取込済み・別の案件では残さない',async t=>{
  const {root,data,get,notify}=implementationPage(t);
  data.changes=[];
  data.instructions=['first','second'].map(id=>({id,taskId:'task',ai:'Claude',policy:{allowedPaths:['a.js'],deniedPaths:[],maxFiles:1,maxLines:1}}));
  data.aiResults=['R1','R2'].map(resultId=>({resultId,ai:'Claude',taskId:'task',instructionId:'second',analysisId:'a.js'}));
  t.mock.method(globalThis,'fetch',async path=>Response.json(
    path==='/api/implementation'?structuredClone(data):{activeProjectId:data.projectId,gitRoot:'/repo',plan:null,summary:{}}));
  await import(new URL('pages/review/ui.js?reselect',root));
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const back=async()=>{notify('loading');notify('ready',data.projectId);await tick();};
  const text=()=>get('reselect').textContent;
  const choose=id=>{get('ai-result').value=id;get('ai-result').onchange();};
  await tick();
  get('instruction').value='second';get('instruction').onchange();
  await back();
  assert.equal(text(),'');
  choose('R1');
  await back();
  assert.equal(get('ai-result').value,'');
  assert.equal(get('import-result').disabled,true);
  assert.match(text(),/選択が外れました.*手順4.*「Claude R1」を選び直してください/);
  assert.doesNotMatch(text(),/手順3/);
  assert.equal(get('result-note').textContent,text());
  await back();
  assert.match(text(),/R1/);
  // 別の結果を選んでもよい。
  choose('R2');
  assert.equal(text()+get('result-note').textContent,'');
  // 読み込みで指示が最初の行に戻ると、手順3から案内する。
  await get('load-project').onclick();
  assert.equal(get('instruction').value,'first');
  assert.match(text(),/手順3.*「Claude second」.*手順4.*「Claude R2」/);
  get('instruction').value='second';get('instruction').onchange();
  assert.doesNotMatch(text(),/手順3/);
  choose('R1');
  // 別の画面で再分析されたら、選べない結果を選ぶようには案内しない。
  data.impacts={task:{...data.impacts.task,id:'newer'}};
  await back();
  assert.match(text(),/選択が外れました.*取り込めません/);
  assert.doesNotMatch(text(),/選び直してください/);
  assert.match(get('result-note').textContent,/取込可能な結果がありません/);
  data.impacts={task:{...data.impacts.task,id:'a.js'}};
  await back();
  assert.match(text(),/R1」を選び直してください/);
  data.changes=[{id:'C',taskId:'task',resultId:'R1',status:'applied',instruction:{},checklist:{},approvals:[],blocks:[],patch:'',impact:data.impacts.task}];
  await back();
  assert.equal(text(),'');
  choose('R2');
  notify('switching');
  assert.equal(text(),'');
  data.projectId='PROJECT-2';
  await back();
  assert.equal(text(),'');
});

test('工程の送信前照合中に切替が始まれば旧工程を再表示せず、承認も送信しない',async t=>{
  const {root,data,get,notify}=implementationPage(t);
  const target={activeProjectId:data.projectId,gitRoot:'/repo'};
  const step={id:'one',digest:'abc',status:'proposed',patch:'diff',title:'工程'};
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const hold=Promise.withResolvers();
  let checking=false,reads=0,posts=0;
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    if(options.method==='POST')posts++;
    if(path==='/api/projects')return checking?hold.promise:Response.json(target);
    if(path==='/api/implementation')return Response.json(data);
    if(path==='/api/state'){
      reads++;
      return Response.json({...target,selectionRevision:1,plan:{steps:[step]},summary:{}});
    }
    return Response.json({});
  });
  await import(new URL('pages/review/ui.js?step-switch',root));
  await tick();
  get('confirmed').click();
  assert.equal(get('apply').disabled,false);
  checking=true;
  get('apply').click();
  notify('switching');
  hold.resolve(Response.json(target));
  await tick();
  assert.equal(posts,0);
  assert.equal(reads,1);
  assert.equal(get('review').hidden,true);
  assert.equal(get('confirmed').checked,false);
  assert.equal(get('apply').disabled,true);
});

test('最新の変更案と承認記録が一致する場合だけ全承認と案内する',async t=>{
  const {root,data,get,notify}=implementationPage(t);
  const change=data.changes[0];
  const blocks=[{id:'block',reason:'修正'}];
  const approval={changeId:'CHANGE-1',digest:'current',blocks};
  Object.assign(change,{id:approval.changeId,digest:'current',status:'applied',blocks,approvals:[approval]});
  t.mock.method(globalThis,'fetch',async path=>Response.json(
    path==='/api/implementation'?data:{activeProjectId:data.projectId,gitRoot:'/repo',plan:null,summary:{}}
  ));
  await import(new URL('pages/review/ui.js?review-state',root));
  await new Promise(resolve=>setImmediate(resolve));
  const state=()=>get('app-nav').dataset.review;
  assert.equal(state(),'approved');
  for(const record of [{digest:'old'},{changeId:'other'},{blocks:[{id:'other'}]},{pendingBlockIds:['other']}]){
    change.approvals=[{...approval,...record}];
    await get('load-project').onclick();
    assert.equal(state(),'unknown');
  }
  change.approvals=[];
  await get('load-project').onclick();
  assert.equal(state(),'unknown');
  change.approvals=[approval];
  await get('load-project').onclick();
  assert.equal(state(),'approved');
  notify('switching');
  assert.equal(state(),'unknown');
});

test('却下を記録した場所に結果を示し、承認と却下の日時と名前を履歴に出す',async t=>{
  const {root,data,get}=implementationPage(t);
  const change=data.changes[0];
  const at='2027-01-02T03:04:05.000Z';
  Object.assign(change,{id:'CHANGE-1',digest:'abc',blocks:[{id:'b',file:'a.js',itemId:'i',reason:'変更'}],
    checklist:{items:[{id:'i',text:'確認'}]},approvals:[{appliedAt:at,blocks:[{reason:'以前の分'}]}]});
  data.signer=null;
  const plan={title:'計画',steps:['新','旧'].map((title,i)=>({id:'s'+i,title,position:i+1,status:'applied',appliedAt:at})),
    signoffs:{s0:{at,name:'田中'},s1:{at:'2020-01-01T00:00:00.000Z',name:'別の承認'}}};
  const posts=[];
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    if(path.endsWith('/reject')){
      posts.push(JSON.parse(options.body));
      return Response.json({id:'CHANGE-1',signoffs:{approvals:[{at}],rejections:[{at,name:null,digest:'abc'}]}});
    }
    return Response.json(path==='/api/implementation'?data:{activeProjectId:data.projectId,gitRoot:'/repo',plan,summary:{}});
  });
  await import(new URL('pages/review/ui.js?reject',root));
  await new Promise(resolve=>setImmediate(resolve));
  const panel=get('ai-review');
  assert.match(panel.textContent,/承認・適用済み 2027.*名前の記録なし：以前の分/);
  assert.match(panel.textContent,/名前なしで記録します/);
  const flow=get('flow').textContent;
  assert.match(flow,/承認・適用した日時2027.*名前 田中.*名前の記録なし/);
  assert.doesNotMatch(flow,/別の承認/);
  const button=[...panel.querySelectorAll('button')].find(b=>b.textContent==='却下として記録');
  panel.querySelector('input').click();
  await button.onclick();
  assert.deepEqual(posts,[{projectId:'PROJECT-1',taskId:'task',changeId:'CHANGE-1',digest:'abc',selectionRevision:0,gitRoot:'/repo'}]);
  assert.match(get('impl-message').textContent,/却下として記録しました/);
  assert.equal(get('reject-state').ownerDocument.activeElement,get('reject-state'));
  assert.match(panel.textContent,/却下の記録 2027.*名前なし.*却下として記録済み/s);
  assert.equal(panel.querySelector('input').checked,true,'選んだブロックを残す');
  assert.match(panel.textContent,/1 ブロック中 1 件を選択/);
  const approve=[...panel.querySelectorAll('button')].find(b=>b.textContent==='選択分を承認してステージ');
  assert.equal(approve.disabled,false,'後から承認もできる');
  panel.querySelector('input').click();
  assert.equal(approve.disabled,true);
});
