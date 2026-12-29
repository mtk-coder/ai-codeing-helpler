import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {JSDOM} from 'jsdom';

test('review page keeps approval disabled when there is no proposal', async t=>{
  const root=new URL('../../../../front/',import.meta.url);
  const html=readFileSync(new URL('pages/review/review.html',root),'utf8');
  const dom=new JSDOM(html,{url:'http://localhost/#sample'});
  const {document}=dom.window;
  globalThis.document=dom.window.document;
  globalThis.location=dom.window.location;
  const hooks=registerHooks({
    resolve(spec,context,next){
      if(spec.startsWith('/static/'))return next(new URL(spec.slice(8),root).href,context);
      return next(spec,context);
    }
  });
  t.after(()=>{
    hooks.deregister();
    dom.window.close();
    delete globalThis.location;
    delete globalThis.document;
  });
  t.mock.method(globalThis,'fetch',async()=>Response.json({plan:null,summary:{}}));
  await import(new URL('pages/review/ui.js',root));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(document.querySelector('#projects').getAttribute('href'),'/projects#sample');
  assert.match(document.querySelector('#title').textContent,/まだ計画/);
  assert.equal(document.querySelector('#review').hidden,true);
  assert.equal(document.querySelector('#apply').disabled,true);
});

function implementationPage(t){
  const root=new URL('../../../../front/',import.meta.url);
  const dom=new JSDOM(readFileSync(new URL('pages/review/review.html',root),'utf8'),{url:'http://localhost/#sample'});
  globalThis.document=dom.window.document;
  globalThis.location=dom.window.location;
  const hooks=registerHooks({resolve(spec,context,next){
    return next(spec.startsWith('/static/')?new URL(spec.slice(8),root).href:spec,context);
  }});
  t.after(()=>{hooks.deregister();dom.window.close();delete globalThis.location;delete globalThis.document;});
  const report=file=>({id:file,direct:[{file,symbols:[]}],features:[],documents:[],tests:[],edges:[],reasons:[]});
  const impact=report('a.js');
  const change={taskId:'task',status:'proposed',impact,patch:'diff',instruction:{},checklist:{},approvals:[],blocks:[]};
  const data={tasks:[{id:'task',blockedBy:[]}],instructions:[],checklists:[],impacts:{task:impact},changes:[change]};
  return {root,data,report,get:id=>dom.window.document.getElementById(id)};
}

test('blocked tasks show predecessor IDs and reanalysis removes stale approval controls',async t=>{
  const {root,data,report,get}=implementationPage(t);
  t.mock.method(globalThis,'fetch',async path=>Response.json(
    path==='/api/implementation'?data:path.endsWith('/impact')?report('b.js'):{plan:null,summary:{}}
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
    return Response.json({plan:null,summary:{}});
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
    if(path==='/api/implementation')return Response.json(data);
    if(path.endsWith('/apply')){
      attempts++;
      change.status='applied';
      change.approvals.push({appliedAt:'now',blocks:change.blocks});
      throw new TypeError('通信断');
    }
    return Response.json({plan:null,summary:{staged:attempts?'a.js':''}});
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
    return Response.json({plan:null,summary:{staged:sent.length?'a.js':''}});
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
  const {root,data,get}=implementationPage(t);
  let active=null;
  t.mock.method(globalThis,'fetch',async path=>{
    if(path==='/api/state')return Response.json({plan:null,summary:{}});
    assert.equal(path,'/api/implementation');
    if(!active)return Response.json({error:'プロジェクトを選択してください。'},{status:409});
    return Response.json(active);
  });
  await import(new URL('pages/review/ui.js?switch',root));
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(get('impl-message').textContent,/選択してください/);
  assert.equal(get('impl-work').hidden,true);
  active={...data,projectId:'A',name:'初期'};
  await get('load-project').onclick();
  assert.equal(get('propose-ai').disabled,true);
  assert.match(get('missing').textContent,/AI 指示.*観点表/);
  get('targets').value='old.js';
  get('reasons').value='旧理由';
  active={...data,projectId:'B',name:'次',tasks:[],changes:[]};
  await get('load-project').onclick();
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

test('proposed diff treats file headers and code lines differently', async t=>{
  const root=new URL('../../../../front/',import.meta.url);
  const html=readFileSync(new URL('pages/review/review.html',root),'utf8');
  const dom=new JSDOM(html,{url:'http://localhost/#sample'});
  globalThis.document=dom.window.document;
  globalThis.location=dom.window.location;
  const hooks=registerHooks({
    resolve(spec,context,next){
      if(spec.startsWith('/static/'))return next(new URL(spec.slice(8),root).href,context);
      return next(spec,context);
    }
  });
  t.after(()=>{
    hooks.deregister();
    dom.window.close();
    delete globalThis.location;
    delete globalThis.document;
  });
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
