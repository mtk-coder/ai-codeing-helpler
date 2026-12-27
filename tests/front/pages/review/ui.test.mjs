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

test('blocked tasks show predecessor IDs and reanalysis removes stale approval controls',async t=>{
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
  const data={tasks:[{id:'task'}],instructions:[],checklists:[],impacts:{task:impact},changes:[change]};
  t.mock.method(globalThis,'fetch',async path=>Response.json(
    path==='/api/implementation'?data:path.endsWith('/impact')?report('b.js'):{plan:null,summary:{}}
  ));
  await import(new URL('pages/review/ui.js?impact',root));
  const get=id=>dom.window.document.getElementById(id);
  await get('load-project').onclick();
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
  assert.equal(dom.window.document.querySelector('#projects').getAttribute('href'),'/projects');
  const shown=dom.window.document.querySelector('#proposal .diff').textContent.split('\n');
  assert.equal(shown[0],'diff --git "a/設定.txt" "b/設定.txt"');
  assert.equal(shown[2],'+++ "b/設定.txt"');
  assert.equal(shown[5],'+'+name);
  const types=[...dom.window.document.querySelectorAll('#proposal .diff span')].map(node=>node.className);
  assert.deepEqual(types,['','meta','meta','meta','remove','add','remove','add']);
});
