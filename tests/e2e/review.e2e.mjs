import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { reviewWorkspace, reviewPage, taskRecords } from '../helpers/review-browser.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, run, patch } from '../helpers/review.mjs';
import { context, snapshot } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

test('Chromium renders the review and requires the approval checkbox', async t=>{
 const {repo,aux:folder,file,launch}=reviewWorkspace(t,'app.txt','旧\n');
 writeFileSync(file,'新\n');
 const diff=join(folder,'test.diff');writeFileSync(diff,git(repo,'diff'));writeFileSync(file,'旧\n');
 const plan=join(folder,'plan.json');
 writeFileSync(join(folder,'plan.md'),'# 操作ガイド\n\n1. **変更**を確認\n2. `app.txt` を確認\n<img src=x>');
 writeFileSync(plan,JSON.stringify({title:'サンプル計画',steps:[{id:'one',title:'一段階',perspective:'画面',reason:'伝わりやすく',verify:'文字を確認'}]}));
 run(repo,'start',plan);
 run(repo,'propose','one',diff);
 const {url}=await launch(repo);
 const page=await reviewPage(t);
 let external=false;
 page.on('request',req=>{if(new URL(req.url()).origin!==url.origin && !req.url().startsWith('blob:'))external=true;});
 for(const [path,type] of [['/dashboard.js','text/javascript'],['/dashboard.css','text/css']]){
   const asset=await fetch(url.origin+path);
   assert.equal(asset.status,200);
   assert.ok(asset.headers.get('content-type').startsWith(type));
   assert.ok((await asset.text()).length>0);
 }
 await page.goto(url.href);
 await page.getByRole('button',{name:'工程の差分を見る'}).press('Enter');
 await page.waitForURL(target=>target.pathname==='/review' && target.searchParams.get('view')==='cli');
 const cliUrl=page.url();
 assert.ok(new URL(cliUrl).hash===url.hash);
 await page.getByRole('heading',{name:'サンプル計画'}).waitFor();
 assert.equal(await page.getByRole('heading',{name:'操作ガイド'}).isVisible(),true);
 assert.equal(await page.locator('#description ol li').count(),2);
 assert.equal(await page.locator('#description strong').textContent(),'変更');
 assert.equal(await page.locator('#description code').textContent(),'app.txt');
 assert.equal(await page.locator('#description img').count(),0);
 // 同一の CLI 計画を両幅で確認。検査ツールはテストプロセスからのみ読み込む。
 await page.evaluate(readFileSync('node_modules/axe-core/axe.min.js','utf8'));
 for(const width of [1440,390]){
   await page.setViewportSize({width,height:844});
   await page.locator('header .shortcut').first().waitFor();
   assert.equal(await page.locator('header .shortcut').count(),4);
   assert.ok(await page.evaluate(()=>globalThis.document.documentElement.scrollWidth<=globalThis.innerWidth));

   const violations=await page.evaluate(async()=> (await globalThis.axe.run()).violations.map(v=>v.id));
   assert.deepEqual(violations,[]);
 }
 await page.locator('header [data-target=summary-label]').press('Enter');
 assert.equal(new URL(page.url()).searchParams.get('view'),'git');
 assert.equal(await page.locator(':focus').getAttribute('id'),'summary-label');
 await page.locator('header [data-target=flow-label]').press('Enter');
 assert.equal(await page.locator(':focus').getAttribute('id'),'flow-label');
 await page.locator('#guide summary').click();
 assert.equal(await page.locator('#description').isVisible(),false);
 const jump=page.getByRole('button',{name:'工程の差分を見る'});
 await jump.press('Enter');
 assert.equal(await page.locator(':focus').getAttribute('id'),'review-label');
 assert.ok(page.url()===cliUrl);
 assert.equal(external,false);
 assert.equal(await page.locator('#flow .chip').textContent(),'承認待ち');
 const button=page.getByRole('button',{name:'承認してこの工程を適用'});
 await button.waitFor();
 assert.equal(await button.isDisabled(),true);
 assert.equal(readFileSync(file,'utf8'),'旧\n');
 await page.getByRole('checkbox').check();
 await button.click();
 await page.getByText('適用しました: 一段階').waitFor();
 await jump.waitFor({state:'detached'});
 assert.equal(await page.locator('#flow .chip').textContent(),'適用済み');
 assert.equal(readFileSync(file,'utf8'),'新\n');
 const downloaded=page.waitForEvent('download');
 await page.getByRole('button',{name:'サマリーをダウンロード'}).click();
 assert.equal((await downloaded).suggestedFilename(),'変更サマリー.md');
});

test('狭幅で提案から部分承認、ステージ済み差分へキーボードで移動できる',async t=>{
  const before=Array.from({length:24},(_,i)=>i+'\n').join('');
  const {repo,aux,file,registry:c,launch}=reviewWorkspace(t,'note.txt',before);
  const diff=patch(aux,repo,before,'first\n'+before.replace('23\n','last\n'));
  const task={id:'TASK-1',title:'長いタスク名'.repeat(18),stepId:null,planId:'PLAN-1'};
  updateProjects(c,db=>{
    db.activeProjectId='PROJECT-1';
    db.projects.push({
      id:db.activeProjectId,name:'試験用',directory:repo,
      ...taskRecords([task,{...task,id:'TASK-2',title:'別のタスク'}]),
      aiRules:{instructions:[{id:'INSTRUCTION-1',taskId:task.id,ai:'Codex',instruction:'先頭と末尾',
        policy:{allowedPaths:['note.txt'],deniedPaths:[],maxFiles:1,maxLines:4}}]},
      checklists:[{id:'CHECKLIST-1',purpose:'implementation',title:'確認',items:[{id:'ITEM-1',text:'範囲'}]}]
    });
    db.projects.push({id:'PROJECT-2',name:'別の作業',directory:aux,records:[],links:[]});
  });
  const {url}=await launch();
  const page=await reviewPage(t,{viewport:{width:320,height:720}});
  page.setDefaultTimeout(8000);
  await page.goto(url.origin+'/review?view=impact'+url.hash);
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
  await page.evaluate(()=>globalThis.dispatchEvent(new globalThis.Event('focus')));
  await page.locator('#reasons').waitFor();
  assert.equal(await page.locator('#patch-file').evaluate(el=>el.files.length),1);
  assert.equal(await page.locator('#reasons').inputValue(),'先頭を追加\n末尾を更新');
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
      assert.match(await nav.locator('.hint strong').textContent(),/差分確認・承認/);
      assert.equal(await page.locator('.directions .primary').textContent(),
        state==='approved'?'テスト設計へ進む':'差分を確認する');
      assert.equal(await page.locator('.directions .move[data-step=test]').textContent(),
        state==='approved'?'テスト設計へ進む':'テスト設計を見る');
      assert.ok(await nav.evaluate(el=>el.scrollWidth<=el.clientWidth));
      if(width===320){
        await nav.locator(".menu-toggle").click();
        const toggle=nav.getByRole('button',{name:'1 設計',exact:true});
        const setup=nav.locator('.track a[data-step=setup]');
        assert.ok(await setup.isHidden());
        await toggle.press('Enter');
        assert.ok(await setup.isVisible());
        await toggle.press('Space');
        assert.ok(await setup.isHidden());
        await page.keyboard.press('Escape');
        assert.ok(await page.locator('.directions .move[data-step=chat]').isVisible());
      }
      await page.locator('.check-diff').press('Enter');
      if(['pending','partial','approved'].includes(state))
        assert.equal(await page.locator(':focus').getAttribute('id'),'blocks-title');
    }
    assert.deepEqual([git(repo,'write-tree'),git(repo,'rev-parse','HEAD'),readFileSync(file,'utf8')],beforeView);
  };
  await inspect('pending');
  await jump('proposal-title');
  await page.locator('#reasons').fill('保存後の追加下書き');
  await page.getByRole('button',{name:'タスクの差分を見る'}).press('Enter');
  assert.equal(await page.locator(':focus').getAttribute('id'),'blocks-title');
  assert.equal(new URL(page.url()).searchParams.get('view'),'blocks');
  page.once('dialog',dialog=>dialog.dismiss());
  await page.locator('.directions .move[data-step=test]').press('Enter');
  assert.equal(await page.locator('#reasons').inputValue(),'保存後の追加下書き');
  await jump('blocks-title');
  assert.equal(await page.locator('html').evaluate(el=>el.scrollWidth),320);
  {
    const picker=page.locator('#app-project');
    page.on('dialog',dialog=>dialog.accept());
    const snapshot=()=>[git(repo,'write-tree'),git(repo,'rev-parse','HEAD'),readFileSync(file,'utf8'),
      readProjects(c).projects[0].records];
    const initial=snapshot();
    let attempts=0;
    page.on('request',req=>{if(req.url().endsWith('/api/implementation/apply'))attempts++;});
    for(const offline of [false,true]){
      await checks.first().check();
      const button=page.locator('#ai-review button.primary');
      const previous=await button.elementHandle();
      const beforeSwitch=page.url();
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
      assert.ok(page.url()===beforeSwitch);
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
  const dependencies=ids=>updateProjects(c,db=>{db.projects[0].tasks[0].dependsOn=ids;});
  dependencies(['TASK-2']);
  await checks.first().press('Space');
  await page.locator('#ai-review button.primary').press('Enter');
  await page.locator('#ai-review').filter({hasText:'TASK-2'}).waitFor();
  assert.equal(await checks.count(),0);
  assert.equal(git(repo,'diff','--cached'),'');
  dependencies([]);
  await page.locator('#load-project').press('Enter');
  await checks.nth(1).waitFor();
  assert.equal(await page.locator('#ai-review button.primary').isDisabled(),true);
  await checks.first().press('Space');
  await page.locator('#ai-review button.primary').press('Enter');
  await page.locator('#impl-message').filter({hasText:'残りは承認待ち'}).waitFor();
  await inspect('partial');
  assert.equal(await checks.count(),1);
  assert.equal(await checks.isChecked(),false);
  assert.equal(await page.locator('#ai-review button.primary').isDisabled(),true);
  assert.equal(git(repo,'show',':note.txt'),'first\n'+before);
  updateProjects(c,db=>{
    const project=db.projects[0];
    project.tasks[0].checklistIds={implementation:'CHECKLIST-2'};
    project.checklists.push({id:'CHECKLIST-2',purpose:'implementation',title:'新しい表',items:[{id:'ITEM-2',text:'別の観点'}]});
  });
  await page.locator('#load-project').click();
  await checks.first().waitFor();
  assert.match(await page.locator('#ai-review').innerText(),/確認[\s\S]*適用済み[\s\S]*範囲/);
  assert.doesNotMatch(await page.locator('#ai-review').innerText(),/新しい表/);
  // 観点表 API が利用できなくても、実装側の候補に案件外や廃止表を復活させない。
  updateProjects(c,db=>{
    const project=db.projects[0];
    project.checklists[1].projectId='PROJECT-2';
    project.checklists.push({...project.checklists[0],id:'CHECK-retired',title:'廃止表'});
    project.retiredChecklistIds=['CHECK-retired'];
  });
  const saved=readProjects(c);
  await page.route('**/api/inspection?*',route=>route.fulfill({status:409,json:{error:'取得失敗'}}));
  await page.locator('#load-project').click();
  await page.locator('#task').waitFor();
  await jump('proposal-title');
  await page.locator('#checklist-note').filter({hasText:'紐付けを確認できません'}).waitFor();
  assert.deepEqual(await page.locator('#checklist option').evaluateAll(options=>options.map(o=>o.value)),['','CHECKLIST-1']);
  assert.equal(await page.locator('#checklist').inputValue(),'');
  assert.match(await page.locator('#ai-review').innerText(),/確認[\s\S]*適用済み[\s\S]*範囲/);
  assert.deepEqual(readProjects(c),saved);
  assert.equal(git(repo,'show',':note.txt'),'first\n'+before);
  await jump('summary-label');
  await page.locator('#show-staged').press('Enter');
  await page.locator('#current-diff').filter({hasText:'+first'}).waitFor();
  await jump('blocks-title');
  assert.equal(await page.locator('html').evaluate(el=>el.scrollWidth),320);
  await checks.first().check();
  await page.locator('#ai-review button.primary').press('Enter');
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
  const {handle}=await import('../../app/server/implementation.mjs');
  const {snapshotTargets,instructionVersion}=await import('../../app/core/ai-results.mjs');
  const before=Array.from({length:24},(_,i)=>i+'\n').join('');
  const {repo,aux,file,registry:c,launch}=reviewWorkspace(t,'note.txt',before);
  const diff=readFileSync(patch(aux,repo,before,'first\n'+before.replace('23\n','last\n')),'utf8');
  const task={id:'TASK-1',title:'合成データ',dependsOn:[],specIds:[],stepId:null,planId:'PLAN-1'};
  const ids={projectId:'PROJECT-1',taskId:task.id,instructionId:'INSTRUCTION-1',resultId:'RESULT-1'};
  updateProjects(c,db=>{
    db.activeProjectId=ids.projectId;
    db.projects.push({id:ids.projectId,name:'試験',directory:repo,...taskRecords([task]),
      aiRules:{rules:[{id:'RULE-1',title:'規約'}],templates:[{id:'TEMPLATE-1',title:'雛形'}],
        instructions:[{id:ids.instructionId,taskId:task.id,ai:'Codex',instruction:'先頭と末尾',
        ruleIds:['RULE-1'],templateId:'TEMPLATE-1',createdAt:new Date().toISOString(),
        policy:{allowedPaths:['note.txt'],deniedPaths:[],maxFiles:1,maxLines:3}}]},
      checklists:[{id:'CHECKLIST-1',purpose:'implementation',title:'確認',items:[{id:'ITEM-1',text:'範囲'}]}]});
  });
  const {url}=await launch();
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
  const gitContext=context(repo);
  const base=snapshot(gitContext);
  const page=await reviewPage(t,{viewport:{width:320,height:720}});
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
  assert.deepEqual(snapshot(gitContext),base);
  assert.ok(await page.locator('#ai-review button.primary').isDisabled());
  assert.equal(readFileSync(file,'utf8'),before);
  assert.ok(await button.isDisabled());
  await checks.first().check();
  await page.locator('#ai-review button.primary').click();
  await page.getByText('選択分を適用しました。残りは承認待ちです。').waitFor();
  assert.equal(git(repo,'show',':note.txt'),'first\n'+before);
  assert.equal(readFileSync(file,'utf8'),'first\n'+before);
  assert.equal(snapshot(gitContext).head,base.head);
  assert.equal(await pairs.count(),1);
  assert.match(await pairs.textContent(),/末尾/);
  assert.ok(await page.locator('#ai-review button.primary').isDisabled());
});
