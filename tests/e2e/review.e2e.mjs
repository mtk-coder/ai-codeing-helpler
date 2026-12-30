import {test} from 'node:test';
import { browserTest } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { git, run, setup, launch, patch, planFile } from '../helpers/review.mjs';
import { context, snapshot } from '../../app/integrations/git.mjs';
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
 await page.goto(url.origin+'/review?view=cli'+url.hash);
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
      id:db.activeProjectId,name:'試験用',directory:repo,tasks:[task,{...task,id:'TASK-2',title:'別のタスク'}],records:[task],links:[],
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
  await page.goto(url.origin+'/review?view=impact'+url.hash);
  // 共通ナビ導入前の単体 CI だけ、確認済みプロジェクトの通知を代行する。
  const withNav=existsSync(new URL('../../front/layouts/nav.js',import.meta.url));
  if(!withNav)await page.locator('#app-nav').evaluate(nav=>{
    Object.assign(nav.dataset,{projectState:'ready',activeProjectId:'PROJECT-1'});
    nav.dispatchEvent(new globalThis.CustomEvent('ach:project-state',{bubbles:true}));
  });
  const jump=async target=>{
    const view={'cli-title':'cli','impl-title':'impact','proposal-title':'proposal','blocks-title':'blocks','summary-label':'git'}[target];
    await page.locator('.screen-links a[href*="view='+view+'"]').press('Enter');
    await page.locator('#'+target).waitFor();
    assert.equal(await page.locator(':focus').getAttribute('id'),target);
    assert.ok(new URL(page.url()).hash===url.hash);
    assert.equal(new URL(page.url()).searchParams.get('view'),view);
  };
  await jump('cli-title');
  await jump('impl-title');
  await page.locator('#targets').fill('note.txt');
  await page.locator('#analyze').press('Enter');
  await page.locator('#impact').filter({hasText:'直接変更'}).waitFor();
  await jump('proposal-title');
  await page.locator('#checklist').selectOption('CHECKLIST-1');
  await page.locator('#patch-file').setInputFiles(diff);
  await page.locator('#reasons').fill('先頭を追加\n末尾を更新');
  if(withNav){
    await page.evaluate(()=>globalThis.dispatchEvent(new globalThis.Event('focus')));
    await page.locator('#reasons').waitFor();
    assert.equal(await page.locator('#patch-file').evaluate(el=>el.files.length),1);
    assert.equal(await page.locator('#reasons').inputValue(),'先頭を追加\n末尾を更新');
  }
  await page.locator('#propose-ai').press('Enter');
  const checks=page.locator('#ai-review input');
  await checks.nth(1).waitFor();
  assert.equal(readFileSync(file,'utf8'),before);
  const nav=page.locator('#app-nav');
  const inspect=async state=>{
    await page.locator('#app-nav[data-review='+state+']').waitFor();
    const beforeView=[git(repo,'write-tree'),git(repo,'rev-parse','HEAD'),readFileSync(file,'utf8')];
    for(const width of [1366,320]){
      await page.setViewportSize({width,height:780});
      assert.equal(await page.locator('main h1').textContent(),'差分確認・承認');
      assert.match(await nav.locator('.hint strong').textContent(),/閲覧中.*実装.*変更レビュー.*差分確認・承認/);
      assert.equal(await nav.locator('.directions .primary').textContent(),
        state==='approved'?'テスト設計へ進む':'差分を確認する');
      assert.equal(await nav.locator('.move[data-step=test]').textContent(),
        state==='approved'?'テスト設計へ進む':'テスト設計を見る');
      assert.ok(await nav.evaluate(el=>el.scrollWidth<=el.clientWidth));
      if(width===320){
        const toggle=nav.getByRole('button',{name:'設計',exact:true});
        const setup=nav.locator('.track a[data-step=setup]');
        assert.ok(await setup.isHidden());
        await toggle.press('Enter');
        assert.ok(await setup.isVisible());
        await toggle.press('Space');
        assert.ok(await setup.isHidden());
        assert.ok(await nav.locator('.move[data-step=chat]').isVisible());
      }
      await nav.locator('.check-diff').press('Enter');
      if(['pending','partial','approved'].includes(state))
        assert.equal(await page.locator(':focus').getAttribute('id'),'blocks-title');
    }
    assert.deepEqual([git(repo,'write-tree'),git(repo,'rev-parse','HEAD'),readFileSync(file,'utf8')],beforeView);
  };
  await inspect('pending');
  await jump('proposal-title');
  await page.locator('#reasons').fill('保存後の追加下書き');
  page.once('dialog',dialog=>dialog.dismiss());
  await nav.locator('.move[data-step=test]').press('Enter');
  assert.equal(await page.locator('#reasons').inputValue(),'保存後の追加下書き');
  await jump('blocks-title');
  assert.equal(await page.locator('html').evaluate(el=>el.scrollWidth),320);
  if(withNav){
    const picker=page.locator('#app-project');
    page.on('dialog',dialog=>dialog.accept());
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
      assert.equal(await nav.getAttribute('data-review'),'unknown');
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
  await inspect('partial');
  assert.equal(await checks.count(),1);
  assert.equal(await checks.isChecked(),false);
  assert.equal(await page.locator('#ai-review button').isDisabled(),true);
  assert.equal(git(repo,'show',':note.txt'),'first\n'+before);
  updateProjects(context(repo),db=>{
    const project=db.projects[0];
    project.tasks[0].checklistIds={implementation:'CHECKLIST-2'};
    project.checklists.push({id:'CHECKLIST-2',purpose:'implementation',title:'新しい表',items:[{id:'ITEM-2',text:'別の観点'}]});
  });
  await page.locator('#load-project').click();
  await checks.first().waitFor();
  assert.match(await page.locator('#ai-review').innerText(),/確認[\s\S]*適用済み[\s\S]*範囲/);
  assert.doesNotMatch(await page.locator('#ai-review').innerText(),/新しい表/);
  // 観点表 API が利用できなくても、実装側の候補に案件外や廃止表を復活させない。
  updateProjects(context(repo),db=>{
    const project=db.projects[0];
    project.checklists[1].projectId='PROJECT-2';
    project.checklists.push({...project.checklists[0],id:'CHECK-retired',title:'廃止表'});
    project.retiredChecklistIds=['CHECK-retired'];
  });
  const saved=readProjects(context(repo));
  await page.route('**/api/inspection?*',route=>route.fulfill({status:409,json:{error:'取得失敗'}}));
  await page.locator('#load-project').click();
  await page.locator('#task').waitFor();
  await jump('proposal-title');
  await page.locator('#checklist-note').filter({hasText:'紐付けを確認できません'}).waitFor();
  assert.deepEqual(await page.locator('#checklist option').evaluateAll(options=>options.map(o=>o.value)),['','CHECKLIST-1']);
  assert.equal(await page.locator('#checklist').inputValue(),'');
  assert.match(await page.locator('#ai-review').innerText(),/確認[\s\S]*適用済み[\s\S]*範囲/);
  assert.deepEqual(readProjects(context(repo)),saved);
  assert.equal(git(repo,'show',':note.txt'),'first\n'+before);
  await jump('summary-label');
  await page.locator('#show-staged').press('Enter');
  await page.locator('#current-diff').filter({hasText:'+first'}).waitFor();
  await jump('blocks-title');
  assert.equal(await page.locator('html').evaluate(el=>el.scrollWidth),320);
  await checks.first().check();
  await page.locator('#ai-review button').press('Enter');
  await inspect('approved');
  assert.equal(git(repo,'show',':note.txt'),'first\n'+before.replace('23\n','last\n'));
  await page.locator('#task').selectOption('TASK-2');
  await inspect('empty');
  await page.locator('#task').selectOption('TASK-1');
  await page.locator('#app-nav[data-review=approved]').waitFor();
  await page.route('**/api/implementation',route=>route.abort(),{times:1});
  await page.locator('#load-project').press('Enter');
  await page.locator('#impl-message.danger').waitFor();
  await inspect('unknown');
  await page.locator('#load-project').click();
  await page.locator('#app-nav[data-review=approved]').waitFor();
  await page.locator('#app-project').selectOption('PROJECT-2');
  await page.locator('#project-name').filter({hasText:'別の作業'}).waitFor();
  await inspect('unknown');
});

test('履歴から Codex 成功結果を明示選択し、理由と差分を確認して部分承認する',async t=>{
  const {chromium}=createRequire(import.meta.url)('playwright');
  const {handle}=await import('../../app/server/implementation.mjs');
  const {snapshotTargets,instructionVersion}=await import('../../app/core/ai-results.mjs');
  const before=Array.from({length:24},(_,i)=>i+'\n').join('');
  const {repo,aux,file}=setup(t,'note.txt',before);
  const diff=readFileSync(patch(aux,repo,before,'first\n'+before.replace('23\n','last\n')),'utf8');
  const c=context(repo);
  const task={id:'TASK-1',title:'合成データ',dependsOn:[],specIds:[],stepId:null,planId:null};
  const ids={projectId:'PROJECT-1',taskId:task.id,instructionId:'INSTRUCTION-1',resultId:'RESULT-1'};
  updateProjects(c,db=>{
    db.activeProjectId=ids.projectId;
    db.projects.push({id:ids.projectId,name:'試験',directory:repo,tasks:[task],records:[task],links:[],
      aiRules:{rules:[{id:'RULE-1',title:'規約'}],templates:[{id:'TEMPLATE-1',title:'雛形'}],
        instructions:[{id:ids.instructionId,taskId:task.id,ai:'Codex',instruction:'先頭と末尾',
        ruleIds:['RULE-1'],templateId:'TEMPLATE-1',createdAt:new Date().toISOString(),
        policy:{allowedPaths:['note.txt'],deniedPaths:[],maxFiles:1,maxLines:3}}]},
      checklists:[{id:'CHECKLIST-1',purpose:'implementation',title:'確認',items:[{id:'ITEM-1',text:'範囲'}]}]});
  });
  const {url}=await launch(t,repo);
  const {id:analysisId}=await handle({c,url:new URL('/api/implementation/impact',url),method:'POST',
    body:{projectId:ids.projectId,taskId:task.id,targets:[{file:'note.txt'}]}});
  updateProjects(c,db=>{
    const project=db.projects[0];
    const [instruction]=project.aiRules.instructions;
    const {targetPaths,targetVersion}=snapshotTargets(project,task.id,instruction.policy,['note.txt']);
    project.aiResults=[{...ids,ai:'Codex',analysisId,targetVersion,targetPaths,status:'success',
      instructionVersion:instructionVersion(project,instruction),
      text:JSON.stringify({patch:diff,blocks:[{reason:'先頭 <img src=x>'},{reason:'末尾'}]})}];
  });
  const base=snapshot(c);
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:720}});
  page.setDefaultTimeout(8000);
  let sent;
  page.on('request',request=>{
    if(request.url().endsWith('/implementation/propose'))sent=request.postDataJSON();
  });
  await page.goto(url.origin+'/ai-rules.html'+url.hash);
  await page.locator('#history summary').filter({hasText:/Codex.*成功/}).click();
  assert.match(await page.locator('#history details').textContent(),/RESULT-1/);
  await page.locator('#review').click();
  const button=page.locator('#import-result');
  await button.waitFor();
  assert.ok(await button.isDisabled());
  await page.locator('#checklist').selectOption('CHECKLIST-1');
  await page.locator('#ai-result').selectOption(ids.resultId);
  assert.equal(sent,undefined);
  await button.click();
  const checks=page.locator('#ai-review input');
  await checks.nth(1).waitFor();
  assert.deepEqual(sent,{...ids,checklistId:'CHECKLIST-1',itemId:'ITEM-1'});
  assert.equal(await page.locator('#ai-review img').count(),0);
  const pairs=page.locator('#ai-review .diff + label');
  assert.deepEqual(await pairs.evaluateAll(labels=>labels.map(label=>[
    label.previousElementSibling.textContent.includes('+first'),
    label.previousElementSibling.textContent.includes('-23\n+last'),
    label.textContent.split(' · ').at(-1),
  ])),[[true,false,'先頭 <img src=x>'],[false,true,'末尾']]);
  assert.deepEqual(snapshot(c),base);
  assert.ok(await page.locator('#ai-review button').isDisabled());
  assert.equal(readFileSync(file,'utf8'),before);
  assert.ok(await button.isDisabled());
  await checks.first().check();
  await page.locator('#ai-review button').click();
  await page.getByText('選択分を適用しました。残りは承認待ちです。').waitFor();
  assert.equal(git(repo,'show',':note.txt'),'first\n'+before);
  assert.equal(readFileSync(file,'utf8'),'first\n'+before);
  assert.equal(snapshot(c).head,base.head);
  assert.equal(await pairs.count(),1);
  assert.match(await pairs.textContent(),/末尾/);
  assert.ok(await page.locator('#ai-review button').isDisabled());
});


browserTest('案件・工程・タスクの実装観点を解決し、不明時は明示選択を待つ',async t=>{
  const {chromium}=createRequire(import.meta.url)('playwright');
  const {repo}=setup(t);
  const c=context(repo);
  const task=(id,extra={})=>({id,title:id,stepId:null,planId:null,...extra});
  const step={stepId:'STEP-1',planId:'PLAN-1'};
  const linkedTask='TASK-00000000-0000-4000-8000-000000000003';
  const project={
    id:'PROJECT-1',name:'試験案件',directory:repo,links:[],records:[],
    defaults:{checklistIds:{implementation:'CHECKLIST-1'}},
    plans:[{id:'PLAN-1',steps:[{id:'STEP-1',title:'工程',checklistIds:{implementation:'CHECKLIST-2'}}]}],
    tasks:[task('TASK-1'),task('TASK-2',step),task(linkedTask,{...step,checklistIds:{implementation:'CHECKLIST-3'}}),
      task('TASK-4',{...step,checklistIds:{implementation:'CHECKLIST-removed'}})],
    checklists:[1,2,3].map(n=>({id:'CHECKLIST-'+n,purpose:'implementation',title:'表'+n,items:[{id:'ITEM-'+n,text:'項目'+n}]}))
  };
  project.records=project.tasks.map(({id,title})=>({id,title}));
  updateProjects(c,db=>{db.activeProjectId=project.id;db.projects.push(project);});
  const {url}=await launch(t,repo);
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const $=id=>page.locator('#'+id);
  const posts=[];
  page.on('request',request=>{if(request.method()==='POST')posts.push(new URL(request.url()).pathname);});
  await page.goto(url.origin+'/review?view=proposal'+url.hash);
  await $('task').waitFor();
  const {overview}=await import('../../app/services/inspection/checklists.mjs');
  if(overview(project).taskChecklists){
    for(const [id,reason] of [[1,/案件/],[2,/工程/],[3,/手動/],[4,/削除|利用できません/]]){
      await $('task').selectOption(id===3?linkedTask:'TASK-'+id);
      assert.equal(await $('checklist').inputValue(),id===4?'':'CHECKLIST-'+id);
      assert.match(await $('checklist-note').innerText(),reason);
    }
    const target=new URL(await $('settings-link').getAttribute('href'),url);
    assert.ok(target.origin===url.origin&&target.hash===url.hash);
    assert.equal(target.pathname+target.search,'/inspection?taskId=TASK-4&purpose=implementation&projectId=PROJECT-1&view=tables&planId=PLAN-1');
    // クエリ付き HTML の配信を導入した構成で実際の画面間遷移も確認する。
    const entry=url.origin+'/?taskId='+linkedTask;
    if((await fetch(entry)).ok){
      assert.equal((await fetch(entry+'&other=1')).status,403);
      await page.goto(entry+url.hash);
      await $('task').waitFor();
      assert.equal(await $('task').inputValue(),linkedTask);
      assert.equal(await $('checklist').inputValue(),'CHECKLIST-3');
      await page.locator('.screen-links a[href*=proposal]').click();
      await $('settings-link').click();
      await $('assignment').waitFor();
      assert.equal(await $('task').inputValue(),linkedTask);
      assert.equal(await $('purpose').inputValue(),'implementation');
      assert.ok(new URL(page.url()).hash===url.hash);
      await page.goto(entry.slice(0,-1)+'9'+url.hash);
      await $('task-note').filter({hasText:'選び直して'}).waitFor();
      assert.equal(await $('task').inputValue(),'');
      assert.ok(await $('task-work').isHidden());
    }
    updateProjects(c,db=>{db.projects[0].defaults={};});
    await page.goto(url.origin+'/review?view=proposal'+url.hash);
    await $('checklist-note').filter({hasText:'複数'}).waitFor();
    assert.equal(await $('checklist').inputValue(),'');
    updateProjects(c,db=>{db.projects[0].checklists.splice(1);});
    await page.reload();
    await $('checklist-note').filter({hasText:'自動'}).waitFor();
    assert.equal(await $('checklist').inputValue(),'CHECKLIST-1');
    await $('task').selectOption('TASK-4');
  }
  assert.equal(await $('checklist').inputValue(),'');
  await $('checklist').selectOption('CHECKLIST-1');
  assert.equal(await $('item').inputValue(),'ITEM-1');
  assert.match(await $('checklist-note').innerText(),/今回のみ/);
  assert.deepEqual(posts,[]);
});


browserTest('タスク画面の実リンクから開いた手動指定の表と項目を変更案に保存する',async t=>{
  const {chromium}=createRequire(import.meta.url)('playwright');
  const {repo,aux}=setup(t);
  const c=context(repo);
  const diff=patch(aux,repo,'initial\n','updated\n');
  const plan={id:'PLAN-a',title:'登録',specIds:[]};
  updateProjects(c,db=>{
    db.activeProjectId='PROJECT-a';
    db.projects.push({
      id:db.activeProjectId,name:'試験案件',directory:c.root,records:[plan],links:[],
      plans:[{...plan,steps:['a','b'].map(id=>({id:'STEP-'+id,title:'工程'+id,dependsOn:[]}))}],
      checklists:['a','b'].map(id=>({id:'CHECK-'+id,title:'表'+id,purpose:'implementation',
        items:[{id:'ITEM-'+id,text:'項目'+id}]}))
    });
  });
  const {url,request}=await launch(t,repo);
  const overview=await (await request('/api/inspection?projectId=PROJECT-a')).json();
  if(!overview.taskChecklists||!readFileSync(new URL('../../front/pages/tasks/tasks.html',import.meta.url),'utf8').includes('id="implement"'))
    return t.skip('タスクの実装リンク・観点表の紐付けを導入した構成で実行');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const $=id=>page.locator('#'+id);
  const tasks=url.origin+'/tasks'+url.hash;
  await page.goto(tasks);
  await $('generate').click();
  const second=page.locator('#list button').nth(1);
  await second.click();
  const taskId=readProjects(c).projects[0].tasks[1].id;
  await page.getByRole('link',{name:'実装観点表を設定する'}).click();
  await $('assignment').waitFor();
  assert.equal(await $('task').inputValue(),taskId);
  await $('table').selectOption('CHECK-b');
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/inspection')&&r.request().method()==='POST');
  await $('assign').click();
  assert.ok((await saved).ok());
  // POST 後の再照合と、合成データの書き込みを競合させない。
  await $('message').filter({hasText:'保存しました。'}).waitFor();
  updateProjects(c,db=>{
    db.projects[0].aiRules={instructions:[{id:'INSTRUCTION-1',taskId,ai:'Codex',instruction:'更新',
      policy:{allowedPaths:['note.txt'],deniedPaths:[],maxFiles:1,maxLines:4}}]};
  });
  await page.goto(tasks);
  await second.click();
  await $('checklists').filter({hasText:'手動指定 ・ 表b'}).waitFor();
  await $('implement').click();
  await $('targets').waitFor();
  assert.ok(new URL(page.url()).hash===url.hash);
  assert.equal(await $('task').inputValue(),taskId);
  assert.equal(await $('checklist').inputValue(),'CHECK-b');
  assert.equal(await $('item').inputValue(),'ITEM-b');
  await $('targets').fill('note.txt');
  await $('analyze').click();
  await $('impact').filter({hasText:'直接変更'}).waitFor();
  await page.locator('.screen-links a[href*=proposal]').click();
  await $('patch-file').setInputFiles(diff);
  await $('reasons').fill('処理を更新');
  await $('propose-ai').click();
  await page.locator('#ai-review input').waitFor();
  const change=readProjects(c).projects[0].records.find(row=>row.id.startsWith('CHANGE-'));
  assert.equal(change.taskId,taskId);
  assert.equal(change.checklistId,'CHECK-b');
  assert.equal(change.checklist.id,'CHECK-b');
  assert.equal(change.blocks[0].itemId,'ITEM-b');
  assert.equal(git(repo,'diff','--cached'),'');
});


browserTest('同一差分の工程でも表示した案件と Git ルートの組だけを承認する',async t=>{
  if(!existsSync(new URL('../../app/server/attachments.mjs',import.meta.url)))
    return t.skip('工程承認の選択情報を中継する共通サーバーとの結合試験');
  const {chromium}=createRequire(import.meta.url)('playwright');
  const repos=['a','b'].map(name=>{
    const {repo,aux,file}=setup(t);
    run(repo,'start',planFile(aux,['same']));
    run(repo,'propose','same',patch(aux,repo,'initial\n','updated\n'));
    const c=context(repo);
    return {id:'PROJECT-'+name,c,file};
  });
  const [a,b]=repos;
  updateProjects(a.c,db=>{
    db.activeProjectId=a.id;
    db.projects=repos.map(({id,c})=>({id,name:id,directory:c.root,records:[],links:[]}));
  });
  const {url,request}=await launch(t,a.c.root);
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const sent=[];
  page.on('request',r=>{if(r.url().endsWith('/api/apply'))sent.push(r.postDataJSON());});
  const state=()=>repos.map(({c,file})=>[snapshot(c),readFileSync(file,'utf8'),readFileSync(c.file,'utf8')]);
  const initial=state();
  const hash=JSON.parse(initial[0][2]).steps[0].digest;
  assert.equal(JSON.parse(initial[1][2]).steps[0].digest,hash);
  const selectionRevision=readProjects(a.c).selectionRevision;
  const approval={activeProjectId:a.id,gitRoot:a.c.root,selectionRevision,id:'same',hash,approved:true};
  const reject=async body=>{
    const res=await request('/api/apply',{method:'POST',headers:{Origin:url.origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(res.status,409);
    assert.deepEqual(state(),initial);
  };
  await page.goto(url.origin+'/review?view=cli'+url.hash);
  const confirm=page.locator('#confirmed');
  const apply=page.locator('#apply');
  const confirmAfterLoad=async target=>{
    // 工程の表示後も実装支援の初期照合が続く。途中で案件を替えるとナビがページを再読込する。
    await page.locator('#impl-message').filter({hasText:'タスクがありません'}).waitFor({state:'attached'});
    assert.ok((await page.locator('#project-name').innerText()).includes(target.id));
    assert.ok((await page.locator('#cli-target').innerText()).includes(target.c.root));
    await confirm.check();
  };
  await confirmAfterLoad(a);
  await reject({...approval,activeProjectId:b.id});
  await reject({...approval,gitRoot:b.c.root});
  // 表示後・事前照合前に往復しても、現在の世代を補完して通さない。
  const switchTo=async id=>{
    const res=await request('/api/projects',{method:'POST',headers:{Origin:url.origin,'Content-Type':'application/json'},
      body:JSON.stringify({action:'switch',id})});
    assert.equal(res.status,200);
  };
  await switchTo(b.id);
  await switchTo(a.id);
  // エラー表示は再取得より早い。GET の git status と試験の write-tree を並行させない。
  const applyAndRefresh=async (target,revision,expectedStatus)=>{
    const previous=await page.locator('#proposal h3').elementHandle();
    let checked,posted;
    const refreshed=page.waitForResponse(response=>{
      const method=response.request().method();
      if(method==='GET'&&response.url().endsWith('/api/projects'))checked=response;
      if(method==='POST'&&response.url().endsWith('/api/apply'))posted=response;
      return (expectedStatus?posted:checked)&&method==='GET'&&response.url().endsWith('/api/state');
    });
    await apply.click();
    const response=await refreshed;
    assert.equal(checked.status(),200);
    assert.equal((await checked.json()).activeProjectId,target.id);
    assert.equal(posted?.status(),expectedStatus);
    assert.equal(response.status(),200);
    const model=await response.json();
    assert.equal(model.activeProjectId,target.id);
    assert.equal(model.gitRoot,target.c.root);
    assert.equal(model.selectionRevision,revision);
    // 同じ案件・差分の再表示でも、前の見出しが置換されたことを確認する。
    await page.waitForFunction(heading=>!heading.isConnected,previous);
    assert.ok((await page.locator('#cli-target').innerText()).includes(target.c.root));
  };
  await applyAndRefresh(a,selectionRevision+2,409);
  await page.locator('#confirmed:enabled:not(:checked)').waitFor();
  assert.ok(await apply.isDisabled());
  assert.deepEqual(sent,[approval]);
  assert.deepEqual(state(),initial);
  await page.reload();
  await confirmAfterLoad(a);
  await switchTo(b.id);
  await applyAndRefresh(b,selectionRevision+3);
  await page.locator('#message').filter({hasText:'承認先'}).waitFor();
  assert.deepEqual(sent,[approval]);
  await reject(approval);
  await page.reload();
  await confirmAfterLoad(b);
  await applyAndRefresh(b,selectionRevision+3,200);
  await page.locator('#message').filter({hasText:'適用しました'}).waitFor();
  assert.deepEqual(sent,[approval,{...approval,activeProjectId:b.id,gitRoot:b.c.root,selectionRevision:selectionRevision+3}]);
  assert.deepEqual(state()[0],initial[0]);
  assert.equal(git(b.c.root,'show',':note.txt'),'updated\n');
  assert.equal(JSON.parse(readFileSync(b.c.file,'utf8')).steps[0].status,'applied');
});
