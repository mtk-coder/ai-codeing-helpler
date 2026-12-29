import {test} from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { git, run, setup, launch, patch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

test('Chromium renders the review and requires the approval checkbox', async t=>{
 const {chromium}=createRequire(import.meta.url)('playwright');
 const {repo,aux:folder,file}=setup(t,'app.txt','旧\n');
 writeFileSync(file,'新\n');
 const diff=join(folder,'test.diff');writeFileSync(diff,git(repo,'diff'));writeFileSync(file,'旧\n');
 const plan=join(folder,'plan.json');
 writeFileSync(join(folder,'plan.md'),'# 操作ガイド\n\n1. **変更**を確認\n2. `app.txt` を確認\n<img src=x>');
 writeFileSync(plan,JSON.stringify({title:'サンプル計画',steps:[{id:'one',title:'一段階',perspective:'画面',reason:'伝わりやすく',verify:'文字を確認'}]}));
 run(repo,'start',plan);
 run(repo,'propose','one',diff);
 const {url}=await launch(t,repo);
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 await page.goto(url.href);
 await page.getByRole('heading',{name:'サンプル計画'}).waitFor();
 assert.equal(await page.getByRole('heading',{name:'操作ガイド'}).isVisible(),true);
 assert.equal(await page.locator('#description ol li').count(),2);
 assert.equal(await page.locator('#description strong').textContent(),'変更');
 assert.equal(await page.locator('#description code').textContent(),'app.txt');
 assert.equal(await page.locator('#description img').count(),0);
 await page.locator('#guide summary').click();
 assert.equal(await page.locator('#description').isVisible(),false);
 const button=page.getByRole('button',{name:'承認してこの工程を適用'});
 await button.waitFor();
 assert.equal(await button.isDisabled(),true);
 assert.equal(readFileSync(file,'utf8'),'旧\n');
 await page.getByRole('checkbox').check();
 await button.click();
 await page.getByText('適用しました: 一段階').waitFor();
 assert.equal(readFileSync(file,'utf8'),'新\n');
 const downloaded=page.waitForEvent('download');
 await page.getByRole('button',{name:'サマリーをダウンロード'}).click();
 assert.equal((await downloaded).suggestedFilename(),'変更サマリー.md');
});

test('狭幅で提案から部分承認、ステージ済み差分へキーボードで移動できる',async t=>{
  const {chromium}=createRequire(import.meta.url)('playwright');
  const before=Array.from({length:24},(_,i)=>i+'\n').join('');
  const {repo,aux,file}=setup(t,'note.txt',before);
  const diff=patch(aux,repo,before,'first\n'+before.replace('23\n','last\n'));
  const task={id:'TASK-1',title:'長いタスク名'.repeat(18),stepId:null,planId:null};
  updateProjects(context(repo),db=>{
    db.activeProjectId='PROJECT-1';
    db.projects.push({
      id:db.activeProjectId,name:'試験用',directory:repo,tasks:[task],records:[task],links:[],
      aiRules:{instructions:[{id:'INSTRUCTION-1',taskId:task.id,ai:'Codex',instruction:'先頭と末尾',
        policy:{allowedPaths:['note.txt'],deniedPaths:[],maxFiles:1,maxLines:4}}]},
      checklists:[{id:'CHECKLIST-1',purpose:'implementation',title:'確認',items:[{id:'ITEM-1',text:'範囲'}]}]
    });
    db.projects.push({id:'PROJECT-2',name:'別の作業',directory:aux,records:[],links:[]});
  });
  const {url}=await launch(t,repo);
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:720}});
  page.setDefaultTimeout(8000);
  await page.goto(url.href);
  // 共通ナビ導入前の単体 CI だけ、確認済みプロジェクトの通知を代行する。
  const withNav=existsSync(new URL('../../front/layouts/nav.js',import.meta.url));
  if(!withNav)await page.locator('#app-nav').evaluate(nav=>{
    Object.assign(nav.dataset,{projectState:'ready',activeProjectId:'PROJECT-1'});
    nav.dispatchEvent(new globalThis.CustomEvent('ach:project-state',{bubbles:true}));
  });
  const jump=async target=>{
    await page.locator('main [data-target="'+target+'"]').first().press('Enter');
    assert.equal(await page.locator(':focus').getAttribute('id'),target);
    assert.ok(page.url()===url.href);
  };
  await jump('cli-title');
  await jump('impl-title');
  await page.locator('#targets').fill('note.txt');
  await page.locator('#analyze').press('Enter');
  await page.locator('#impact').filter({hasText:'直接変更'}).waitFor();
  await jump('proposal-title');
  await page.locator('#patch-file').setInputFiles(diff);
  await page.locator('#reasons').fill('先頭を追加\n末尾を更新');
  if(withNav){
    await page.evaluate(()=>globalThis.dispatchEvent(new globalThis.Event('focus')));
    await page.locator('#targets').waitFor();
    assert.equal(await page.locator('#patch-file').evaluate(el=>el.files.length),1);
    assert.equal(await page.locator('#reasons').inputValue(),'先頭を追加\n末尾を更新');
  }
  await page.locator('#propose-ai').press('Enter');
  const checks=page.locator('#ai-review input');
  await checks.nth(1).waitFor();
  assert.equal(readFileSync(file,'utf8'),before);
  await jump('blocks-title');
  assert.equal(await page.locator('html').evaluate(el=>el.scrollWidth),320);
  if(withNav){
    const picker=page.locator('#app-project');
    const snapshot=()=>[git(repo,'write-tree'),git(repo,'rev-parse','HEAD'),readFileSync(file,'utf8'),
      readProjects(context(repo)).projects[0].records];
    const initial=snapshot();
    let attempts=0;
    page.on('request',req=>{if(req.url().endsWith('/api/implementation/apply'))attempts++;});
    for(const offline of [false,true]){
      await checks.first().check();
      const button=page.locator('#ai-review button');
      const previous=await button.elementHandle();
      const point=await button.boundingBox();
      const hold=Promise.withResolvers();
      const started=Promise.withResolvers();
      await page.route('**/api/projects',async route=>{
        if(route.request().method()!=='POST')return route.continue();
        started.resolve();
        await hold.promise;
        await route.fulfill({status:409,json:{error:'競合'}});
      },{times:1});
      await picker.selectOption('PROJECT-2');
      await started.promise;
      assert.equal(await checks.count(),0);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
      await page.mouse.click(point.x+4,point.y+4);
      await previous.evaluate(el=>el.click());
      assert.equal(attempts,0);
      assert.deepEqual(snapshot(),initial);
      if(offline)await page.route('**/api/projects',route=>route.abort(),{times:1});
      hold.resolve();
      if(offline){
        await page.locator('#app-nav[data-project-state=error]').waitFor();
        assert.equal(await checks.count(),0);
        await page.reload();
      }
      await checks.nth(1).waitFor();
      assert.equal(await checks.first().isChecked(),false);
      assert.equal(await button.isDisabled(),true);
    }
    await checks.first().check();
    await picker.selectOption('PROJECT-2');
    await page.locator('#project-name').filter({hasText:'別の作業'}).waitFor();
    assert.equal(await checks.count(),0);
    await picker.selectOption('PROJECT-1');
    await checks.nth(1).waitFor();
    assert.equal(await checks.first().isChecked(),false);
    assert.equal(attempts,0);
    assert.deepEqual(snapshot(),initial);
  }
  // 表示後に先行タスクが追加された場合、409 のあとに古い選択を再利用できない。
  const dependencies=ids=>updateProjects(context(repo),db=>{db.projects[0].tasks[0].dependsOn=ids;});
  dependencies(['TASK-prior']);
  await checks.first().press('Space');
  await page.locator('#ai-review button').press('Enter');
  await page.locator('#ai-review').filter({hasText:'TASK-prior'}).waitFor();
  assert.equal(await checks.count(),0);
  assert.equal(git(repo,'diff','--cached'),'');
  dependencies([]);
  await page.locator('#load-project').press('Enter');
  await checks.nth(1).waitFor();
  assert.equal(await page.locator('#ai-review button').isDisabled(),true);
  await checks.first().press('Space');
  await page.locator('#ai-review button').press('Enter');
  await page.locator('#impl-message').filter({hasText:'残りは承認待ち'}).waitFor();
  assert.equal(await checks.count(),1);
  assert.equal(await checks.isChecked(),false);
  assert.equal(await page.locator('#ai-review button').isDisabled(),true);
  assert.equal(git(repo,'show',':note.txt'),'first\n'+before);
  await jump('summary-label');
  await page.locator('#show-staged').press('Enter');
  await page.locator('#current-diff').filter({hasText:'+first'}).waitFor();
  assert.equal(await page.locator('html').evaluate(el=>el.scrollWidth),320);
});

test('AI 成功結果を明示選択し、理由と差分を確認して部分承認する',async t=>{
  const {chromium}=createRequire(import.meta.url)('playwright');
  const {handle}=await import('../../app/server/implementation.mjs');
  const trace=await import('../../app/core/trace.mjs');
  const {checkChanges}=await import('../../app/core/ai-rules.mjs');
  const before=Array.from({length:24},(_,i)=>i+'\n').join('');
  const {repo,aux,file}=setup(t,'note.txt',before);
  const diff=readFileSync(patch(aux,repo,before,'first\n'+before.replace('23\n','last\n')),'utf8');
  const c=context(repo);
  const task={id:'TASK-1',title:'合成データ',stepId:null,planId:null};
  const ids={projectId:'PROJECT-1',taskId:task.id,instructionId:'INSTRUCTION-1',resultId:'RESULT-1'};
  updateProjects(c,db=>{
    db.activeProjectId=ids.projectId;
    db.projects.push({id:ids.projectId,name:'試験',directory:repo,tasks:[task],records:[task],links:[],
      aiRules:{instructions:[{id:ids.instructionId,taskId:task.id,ai:'Claude',instruction:'先頭と末尾',
        policy:{allowedPaths:['note.txt'],deniedPaths:[],maxFiles:1,maxLines:3}}]},
      checklists:[{id:'CHECKLIST-1',purpose:'implementation',title:'確認',items:[{id:'ITEM-1',text:'範囲'}]}]});
  });
  const {url}=await launch(t,repo);
  const {id:analysisId}=await handle({c,url:new URL('/api/implementation/impact',url),method:'POST',
    body:{projectId:ids.projectId,taskId:task.id,targets:[{file:'note.txt'}]}});
  const row={...ids,ai:'Claude',analysisId,targetVersion:'v1'};
  const tools={...trace,readProjects,updateProjects,checkChanges,assertStoredPolicySafe:()=>{},assertStoredInstructionSafe:()=>{},
    safeStoredInstructionForDisplay:structuredClone,listAiResults:()=>[row],
    getAiResult:()=>({...row,targetPaths:['note.txt'],text:JSON.stringify({patch:diff,
      blocks:[{reason:'先頭 <img src=x>'},{reason:'末尾'}]})}),assertAiResultCurrent:()=>{},assertAiInstructionCurrent:()=>{}};
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:720}});
  page.setDefaultTimeout(8000);
  // HTTP の実装支援ルートだけに成功結果のローカル代役を注入する。
  let sent;
  await page.route('**/api/implementation**',async route=>{
    const request=route.request();
    const body=request.postDataJSON();
    if(request.url().endsWith('/propose'))sent=body;
    const json=await handle({c,url:new URL(request.url()),method:request.method(),body},tools);
    await route.fulfill({json});
  });
  await page.goto(url.href);
  if(!existsSync(new URL('../../front/layouts/nav.js',import.meta.url)))await page.locator('#app-nav').evaluate(nav=>{
    Object.assign(nav.dataset,{projectState:'ready',activeProjectId:'PROJECT-1'});
    nav.dispatchEvent(new globalThis.CustomEvent('ach:project-state',{bubbles:true}));
  });
  const button=page.locator('#import-result');
  await button.waitFor();
  assert.ok(await button.isDisabled());
  await page.locator('#ai-result').selectOption(ids.resultId);
  assert.equal(sent,undefined);
  await button.click();
  const checks=page.locator('#ai-review input');
  await checks.nth(1).waitFor();
  assert.deepEqual(sent,{...ids,checklistId:'CHECKLIST-1',itemId:'ITEM-1'});
  assert.equal(await page.locator('#ai-review img').count(),0);
  assert.match(await page.locator('#ai-review').textContent(),/先頭 <img src=x>/);
  assert.equal(readFileSync(file,'utf8'),before);
  assert.ok(await button.isDisabled());
  await checks.first().check();
  await page.locator('#ai-review button').click();
  await page.getByText('選択分を適用しました。残りは承認待ちです。').waitFor();
  assert.equal(git(repo,'show',':note.txt'),'first\n'+before);
  assert.ok(await page.locator('#ai-review button').isDisabled());
});
