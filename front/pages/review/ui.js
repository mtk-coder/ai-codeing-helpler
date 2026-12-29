import { api } from '/static/api/client.js';
import { renderMarkdown } from '/static/components/markdown.js';
import { el } from '/static/utils/dom.js';

const $=id=>document.getElementById(id);
// URL フラグメントは認証用なのでページ内移動では書き換えない。
for(const button of document.querySelectorAll('main button[data-target]')){
  button.onclick=()=>$(button.dataset.target).focus();
}
let proposed=null;
let busy=false;
function note(message,error=false){$('message').textContent=message;$('message').classList.toggle('danger',error);}
const labels={waiting:'未提案',proposed:'承認待ち',applied:'適用済み'};
// Git は日本語のファイル名を "\346\227\245" のような UTF-8 の 8 進表記にすることがある。表示時だけ元の文字に戻す。
function readablePath(line){
  return line.replace(/\\\\|(?:\\[23][0-7]{2})+/g,escaped=>{
    if(escaped==='\\\\')return escaped;
    try{return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(escaped.slice(1).split('\\'),n=>parseInt(n,8)));}
    catch{return escaped;}
  });
}
function render(model){
  const p=model.plan;
  $('guide').hidden=!p?.description;
  renderMarkdown($('description'),p?.description);
  $('title').textContent=p?p.title:'まだ計画がありません。CLI の start で計画を作成できます。';
  const flow=$('flow');flow.replaceChildren();
  for(const step of p?.steps??[]){
    const card=el('li',undefined,step.status);
    const chip=el('span',labels[step.status]||step.status,'chip');
    card.append(el('h4',step.position+'. '+step.title),chip);
    const dl=el('dl');
    for(const [k,v] of [['観点',step.perspective],['理由',step.reason],['確認方法（計画）',step.verify]]){
      dl.append(el('dt',k),el('dd',v));
    }
    if(step.appliedAt){dl.append(el('dt','適用日時'),el('dd', new Date(step.appliedAt).toLocaleString('ja-JP')));}
    card.append(dl);flow.append(card);
  }
  proposed=p?.steps.find(s=>s.status==='proposed')||null;
  // 承認対象は工程と一緒に表示した値に固定し、送信直前の再取得で更新しない。
  if(proposed){
    const {activeProjectId,gitRoot,selectionRevision}=model;
    proposed={...proposed,approval:{activeProjectId,gitRoot,selectionRevision}};
  }
  $('review').hidden=!proposed;
  $('confirmed').checked=false;
  $('apply').disabled=true;
  const proposal=$('proposal');proposal.replaceChildren();
  if(proposed){
    proposal.append(el('h3',proposed.title),el('pre',proposed.stat),el('p','SHA-256: '+proposed.digest,'hash'));
    const diff=el('pre',undefined,'diff');
    const fragment=document.createDocumentFragment();
    let header=true;
    for(const raw of proposed.patch.replace(/\n$/,'').split('\n')){
      // コード本文は変えず、ファイルごとのヘッダーだけを読みやすくする。
      if(raw.startsWith('diff --git '))header=true;
      else if(raw.startsWith('@@'))header=false;
      const line=header?readablePath(raw):raw;
      // 本文では「-- コメント」の削除も --- で始まるため、ファイル名の行かどうかはヘッダー内かで決める。
      const type=header?(/^(?:\+\+\+|---)/.test(line)?'meta':''):{'+':'add','-':'remove','@':'meta'}[line[0]];
      fragment.append(el('span',line+'\n',type));
    }
    diff.append(fragment);proposal.append(diff);
  }
  $('current-diff').hidden=true;
  $('current-diff').textContent='';
  $('current-diff-label').textContent='';
  for(const id of ['status','staged','unstaged'])$(id).textContent=model.summary[id]||'なし';
}
let stateRequest=0;
let diffRequest=0;
async function refresh(clear=true){
  const request=++stateRequest;
  $('confirmed').checked=false;
  $('apply').disabled=true;
  proposed=null;
  try{
    const model=await api('/api/state');
    if(request!==stateRequest)return false;
    diffRequest++;
    render(model);
    if(clear)note('');
    return true;
  }catch(e){
    if(request!==stateRequest)return false;
    diffRequest++;
    proposed=null;$('apply').disabled=true;$('review').hidden=true;
    for(const id of ['status','staged','unstaged'])$(id).textContent='未確認';
    $('current-diff').hidden=true;$('current-diff-label').textContent='';
    approvalLocked=true;
    if(project)showChange();
    note('Git 状態は未確認です。'+e.message,true);
    return false;
  }
}
$('refresh').onclick=$('refresh-git').onclick=()=>{if(!busy)refresh();};
$('confirmed').addEventListener('change',()=>{$('apply').disabled=busy||!proposed||!$('confirmed').checked;});
$('apply').addEventListener('click',async()=>{
  if(busy||!proposed||!$('confirmed').checked)return;
  busy=true;$('apply').disabled=true;$('confirmed').disabled=true;
  try{
    const {applied}=await api('/api/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...proposed.approval,id:proposed.id,hash:proposed.digest,approved:true})});
    note('適用しました: '+applied);await refresh(false);
  }catch(e){note(e.message,true);await refresh(false);}
  finally{busy=false;$('confirmed').disabled=false;}
});
$('report').addEventListener('click',async()=>{
  try{
    const txt=await api('/api/report');const url=URL.createObjectURL(new Blob([txt],{type:'text/markdown;charset=utf-8'}));
    const link=el('a');link.href=url;link.download='変更サマリー.md';document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(e){note(e.message,true);}
});
for(const kind of ['staged','unstaged']){
  $('show-'+kind).addEventListener('click',async()=>{
    const request=++diffRequest;
    $('current-diff').hidden=true;
    $('current-diff-label').textContent='差分を取得中…';
    try{
      const {diff,truncated}=await api('/api/diff/'+kind);
      if(request!==diffRequest)return;
      $('current-diff').textContent=diff||'差分なし。未追跡ファイルは上の一覧に表示されます。';
      $('current-diff-label').textContent=(kind==='staged'?'ステージ済み':'未ステージ')+(truncated?'差分（先頭512 KiBのみ）':'差分');
      $('current-diff').hidden=false;
    }catch(e){
      if(request===diffRequest)$('current-diff-label').textContent=e.message;
    }
  });
}
$('projects').href='/projects'+location.hash;
let project;
let lastSelection;
let draft;
let approvalLocked=true;
const taskId=()=>$('task').value;
let selectionVersion=0;
const switchMessage='プロジェクトの切替後に選択中のプロジェクトを再読込してください。';
const nav=$('app-nav');
let pendingSelection=false;
let resyncRequested=false;
function activeProject(){
  return nav.dataset.projectState==='ready' ? nav.dataset.activeProjectId : '';
}
function requestResync(){
  if(resyncRequested)return;
  resyncRequested=true;
  document.dispatchEvent(new document.defaultView.Event('ach:project-resync'));
}
function checkSelection(version,id){
  const picker=$('app-project');
  if(version!==selectionVersion || !id || activeProject()!==id ||
    (picker && (picker.disabled || picker.value!==id))){
    clearProject();
    if(version===selectionVersion && activeProject() && id && activeProject()!==id)requestResync();
    throw new Error(switchMessage);
  }
}
async function verifySelection(version,id){
  checkSelection(version,id);
  let current;
  try{
    current=await api('/api/projects',{cache:'no-store'});
  }catch{
    clearProject();
    throw new Error('作業対象を確認できません。プロジェクトを再読込してください。');
  }
  checkSelection(version,id);
  if(current?.activeProjectId!==id){
    clearProject();
    requestResync();
    throw new Error(switchMessage);
  }
  resyncRequested=false;
}
function syncSelection(){
  // 切替 POST より前に選択を破棄し、旧リクエストの応答による再表示も防ぐ。
  selectionVersion++;
  lastSelection=null;
  // ファイル選択や別ウィンドウからの復帰でもナビは loading を通知する。
  // 同じ対象の再確認中だけ入力欄を非表示で保持し、承認の選択は必ず破棄する。
  if(nav.dataset.projectState==='loading' && project && !$('impl-work').inert){
    draft={projectId:project.projectId,taskId:taskId(),instruction:$('instruction').value,
      checklist:$('checklist').value,item:$('item').value};
  }
  const keepDraft=draft && (nav.dataset.projectState==='loading' || activeProject()===draft.projectId);
  clearProject(keepDraft);
  pendingSelection=Boolean(activeProject());
  $('load-project').disabled=!pendingSelection || $('impl-work').inert;
  if(pendingSelection){
    if(!$('impl-work').inert)readSelection();
  }else{
    $('impl-message').textContent=({
      ready:'プロジェクト管理でプロジェクトを選択してください。',
      loading:'作業対象を確認しています。',
      switching:'切替中です。実装支援の操作を停止しています。'
    })[nav.dataset.projectState]??'作業対象が未確認です。ページを再読込してください。';
  }
}
function options(id,rows,label){
  $(id).replaceChildren(...rows.map(row=>{
    const option=el('option',label(row));option.value=row.id;return option;
  }));
}
function impactText(report){
  return report?[
    '直接変更  '+report.direct.map(t=>(t.newFile?'新規 ':'')+t.file+' '+t.symbols.join(', ')).join(' / '),
    '関連機能候補  '+report.features.join(', '),
    '見直す資料  '+report.documents.join(', '),
    'テスト候補  '+report.tests.join(', '),
    'リスク '+report.risk+'  '+report.reasons.join(' / '),
    '参照関係（文字列検索による候補）',
    ...report.edges.map(e=>e.from+':'+e.line+' → '+e.to+'  '+e.reference)
  ].join('\n'):'未分析';
}
async function runImplementation(action,focus){
  const version=selectionVersion;
  const panel=$('impl-work');
  if(panel.inert)return;
  panel.inert=true;$('load-project').disabled=true;
  const message=$('impl-message');
  message.classList.remove('danger');
  message.textContent='確認中…';
  try{message.textContent=await action();}
  catch(error){
    message.textContent=error.message;
    message.classList.add('danger');
    if(focus)focus='impl-message';
  }finally{
    panel.inert=false;$('load-project').disabled=!activeProject();
    if(pendingSelection)readSelection();
    else if(version!==selectionVersion)message.textContent=switchMessage;
    else if(focus)$(focus).focus();
  }
}
async function sendImplementation(action,data){
  const version=selectionVersion;
  if(!project)throw new Error(switchMessage);
  const id=project.projectId;
  // 表示した提案の選択情報を固定する。直前の再照合では置き換えない。
  const target=action==='apply'?{selectionRevision:project.selectionRevision,gitRoot:project.gitRoot}:{};
  await verifySelection(version,id);
  checkSelection(version,id);
  const result=await api('/api/implementation/'+action,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({projectId:id,taskId:taskId(),...data,...target})});
  await verifySelection(version,id);
  return result;
}
function showChange(change){
  const panel=$('ai-review');panel.replaceChildren();
  if(approvalLocked){
    panel.append(el('p','承認するにはプロジェクトを再読込してください。','danger'));
    return;
  }
  const blockedBy=project.tasks.find(t=>t.id===taskId())?.blockedBy??[];
  if(blockedBy.length){
    panel.append(el('p','未完了の先行タスク ID: '+blockedBy.join(', ')+'。完了後にプロジェクトを読み込んでください。','danger'));
  }
  if(!change){panel.append(el('p','提案なし'));return;}
  panel.append(el('p',change.id+' / '+(labels[change.status]??change.status)+' / SHA-256 '+change.digest,'hash'),
    el('p',change.instruction.ai+' · '+change.checklist.title),el('pre',change.instruction.instruction));
  if(change.resultId)panel.append(el('p','指示 '+change.instructionId+' / AI 結果 '+change.resultId,'hash'));
  panel.append(el('h4','この提案の影響分析'),el('pre',impactText(change.impact)));
  for(const approval of change.approvals)panel.append(el('p','適用済み '+approval.appliedAt+' '+approval.blocks.map(b=>b.reason).join(' / ')));
  if(change.blockedReason)panel.append(el('p',change.blockedReason,'danger'));
  if(change.status!=='proposed')return;
  // 保存結果は検証済みの通常編集のみ。各 hunk の直後に対応する承認欄を置く。
  const diffs=[];
  let diff=el('pre',undefined,'diff');
  panel.append(diff);
  for(const line of change.patch.split('\n')){
    if(change.resultId){
      const hunk=line.startsWith('@@ -');
      if(diffs.at(-1)===diff&&(hunk||line.startsWith('diff --git '))){
        diff=el('pre',undefined,'diff');
        panel.append(diff);
      }
      if(hunk)diffs.push(diff);
    }
    diff.append(el('span',line+'\n',({'+':'add','-':'remove','@':'meta'})[line[0]]));
  }
  if(change.resultId&&diffs.length!==change.blocks.length){
    panel.append(el('p','差分と変更理由の件数が一致しません。','danger'));
    return;
  }
  if(!change.impact?.id||change.impact.id!==project.impacts[taskId()]?.id){
    panel.append(el('p','最新の影響分析で再提案してください。','danger'));
    return;
  }
  if(blockedBy.length)return;
  const button=el('button','選択したブロックを承認してステージ','primary');
  const count=el('p');
  count.setAttribute('role','status');
  button.disabled=true;
  const ids=new Set();
  const updateCount=()=>{count.textContent=change.blocks.length+' ブロック中 '+ids.size+' 件を選択';};
  updateCount();
  for(const [index,block] of change.blocks.entries()){
    const label=el('label');
    const input=el('input');input.type='checkbox';
    input.onchange=()=>{
      if(input.checked)ids.add(block.id);else ids.delete(block.id);
      updateCount();
      button.disabled=approvalLocked||!button.isConnected||!ids.size;
    };
    const item=change.checklist.items.find(i=>i.id===block.itemId);
    label.append(input,readablePath(block.file)+' '+block.range+' · '+item.text+' · '+block.reason);
    if(change.resultId)diffs[index].after(label);
    else panel.append(label);
  }
  button.onclick=()=>runImplementation(async()=>{
    if(approvalLocked||button.disabled||!button.isConnected)return;
    button.disabled=true;
    approvalLocked=true;
    let result;
    try{
      result=await sendImplementation('apply',{changeId:change.id,digest:change.digest,approved:true,blockIds:[...ids]});
    }catch(error){
      if(!project)throw error;
      // 409 や通信断の後は古い選択を破棄し、最新の依存状態が届くまで承認を再開しない。
      panel.replaceChildren();
      $('impl-message').textContent=error.message+' 最新の状態を確認しています。';
      try{await loadProject();}
      catch(reloadError){
        return error.message+' '+reloadError.message;
      }
      return error.message;
    }
    project.changes=project.changes.map(r=>r.id===result.id?result:r);
    if(!await refresh(false))return '適用済みですが Git 状態は未確認です。プロジェクトを再読込してください。';
    if(!project)throw new Error(switchMessage);
    await verifySelection(selectionVersion,project.projectId);
    approvalLocked=false;
    showChange(result);
    return result.status==='applied'?'すべて適用しました':'選択分を適用しました。残りは承認待ちです。';
  },'impl-message');
  panel.append(count,button);
}
function showResults(){
  const rows=(project.aiResults??[]).filter(r=>r.taskId===taskId()&&r.instructionId===$('instruction').value);
  const picker=$('ai-result');
  options('ai-result',[{id:''}],()=>rows.length?'結果を選択':'成功結果なし');
  for(const row of rows){
    const change=project.changes.find(c=>c.resultId===row.resultId);
    const suffix=change?'取込済み '+change.id:row.analysisId!==project.impacts[taskId()]?.id?'再分析前':'';
    const option=el('option',row.ai+' '+row.resultId+' '+suffix);
    option.value=row.resultId;
    option.disabled=Boolean(suffix);
    picker.append(option);
  }
  picker.disabled=picker.options.length===1;
  proposalRequirements();
}
function showInstruction(){
  showResults();
  $('prompt').textContent=project.instructions.find(i=>i.id===$('instruction').value)?.instruction??'指示なし';
}
function showChecklist(){
  options('item',project.checklists.find(c=>c.id===$('checklist').value)?.items??[],i=>i.text);
  proposalRequirements();
}
function proposalRequirements(){
  const missing=[];
  if(!project.impacts[taskId()]?.id)missing.push('影響分析');
  if(!$('instruction').value)missing.push('このタスクの AI 指示');
  if(!$('item').value)missing.push('実装観点表の項目');
  $('missing').textContent=missing.length?'登録に必要なもの：'+missing.join('、'):'';
  $('propose-ai').disabled=missing.length>0;
  $('import-result').disabled=missing.length>0||!$('ai-result').value;
}
function clearInputs(){
  $('targets').value='';$('reasons').value='';$('patch-file').value='';
}
function showTask(restore=false){
  if(!project)return;
  const id=taskId();
  options('instruction',project.instructions.filter(i=>i.taskId===id),i=>i.ai+' '+i.id);
  showInstruction();
  if(restore===true){
    // 指示や観点が削除されていれば空のままにして、別の項目への自動置換を防ぐ。
    $('instruction').value=draft.instruction;
    $('checklist').value=draft.checklist;
    showChecklist();
    $('item').value=draft.item;
    showInstruction();
    draft=null;
  }else clearInputs();
  proposalRequirements();
  $('impact').textContent=impactText(project.impacts[id]);
  showChange(project.changes.findLast(r=>r.taskId===id));
}
function clearProject(keepDraft=false){
  project=null;
  approvalLocked=true;
  $('impl-work').hidden=true;
  $('project-name').textContent='';
  $('ai-review').replaceChildren();
  for(const id of ['task','instruction','checklist','item','impact','prompt','missing','ai-result'])$(id).replaceChildren();
  if(!keepDraft){
    draft=null;
    clearInputs();
  }
}
async function loadProject(){
  const version=selectionVersion;
  if(project)lastSelection={projectId:project.projectId,taskId:taskId()};
  clearProject(Boolean(draft));
  checkSelection(version,activeProject());
  // 適用応答だけが失われた場合も、履歴と Git の両方を確認してから選択を作り直す。
  const state=refresh();
  const request=stateRequest;
  const [implementation,confirmed]=await Promise.allSettled([api('/api/implementation'),state]);
  if(implementation.status==='rejected')
    throw new Error(implementation.reason.message+' プロジェクトを再読込してください。');
  if(!confirmed.value||request!==stateRequest)
    throw new Error('Git 状態は未確認です。プロジェクトを再読込してください。');
  const latest=implementation.value;
  await verifySelection(version,latest.projectId);
  if(!latest.tasks.every(task=>Array.isArray(task.blockedBy)))throw new Error('先行タスクの状態を確認できません。');
  project=latest;
  if(draft && (draft.projectId!==project.projectId || !project.tasks.some(t=>t.id===draft.taskId))){
    draft=null;
    clearInputs();
  }
  $('project-name').textContent=project.name+' · '+project.projectId;
  options('task',project.tasks,t=>t.title+' / '+t.id+' / '+(t.stepId??'手動タスク'));
  if(lastSelection?.projectId===project.projectId&&project.tasks.some(t=>t.id===lastSelection?.taskId))
    $('task').value=lastSelection.taskId;
  if(draft)$('task').value=draft.taskId;
  options('checklist',project.checklists,c=>c.title);
  showChecklist();
  approvalLocked=!project.tasks.length;
  showTask(Boolean(draft));$('impl-work').hidden=approvalLocked;
}
function readSelection(){
  pendingSelection=false;
  return runImplementation(async()=>{
    await loadProject();
    return project.tasks.length?'タスクを選んでください。':'タスクがありません。タスク管理で登録してください。';
  });
}
$('load-project').onclick=readSelection;
$('task').onchange=()=>showTask();
$('instruction').onchange=()=>{showInstruction();proposalRequirements();};
$('checklist').onchange=showChecklist;
$('item').onchange=proposalRequirements;
$('analyze').onclick=()=>runImplementation(async()=>{
  const targets=$('targets').value.trim().split('\n').map(line=>{
    const [file,names='']=line.split('\t');
    const newFile=file.startsWith('+ ');
    return {file:newFile?file.slice(2):file,newFile,symbols:names.split(',').map(s=>s.trim()).filter(Boolean)};
  });
  const report=await sendImplementation('impact',{targets});
  project.impacts[taskId()]=report;$('impact').textContent=impactText(report);
  showResults();
  showChange(project.changes.findLast(r=>r.taskId===taskId()));
  return '影響候補を確認してください。';
},'impact');
$('ai-result').onchange=proposalRequirements;
$('import-result').onclick=()=>runImplementation(async()=>{
  if(approvalLocked||$('import-result').disabled)throw new Error('プロジェクトと結果を再確認してください。');
  const change=await sendImplementation('propose',{instructionId:$('instruction').value,
    resultId:$('ai-result').value,checklistId:$('checklist').value,itemId:$('item').value});
  project.changes.push(change);
  showResults();
  showChange(change);
  return 'AI 結果を取り込みました。差分と変更理由を確認してください。';
},'blocks-title');
$('propose-ai').onclick=()=>runImplementation(async()=>{
  const file=$('patch-file').files[0];
  if(!file||file.size>512*1024)throw new Error('512 KiB 以下の差分を選択してください。');
  const patch=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
  const annotations=$('reasons').value.trim().split('\n').map(reason=>({reason,itemId:$('item').value}));
  const change=await sendImplementation('propose',{patch,instructionId:$('instruction').value,checklistId:$('checklist').value,annotations});
  project.changes.push(change);showChange(change);
  return '提案を保存しました。変更前（−）と変更後（＋）を確認してください。';
},'blocks-title');
document.addEventListener('ach:project-state',syncSelection);
function resume(){
  if(!project||$('impl-work').inert)return;
  const version=selectionVersion;
  const id=project.projectId;
  runImplementation(async()=>{
    await verifySelection(version,id);
    return project.tasks.length?'対象を再確認しました。':'タスクがありません。';
  });
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)resume();});
document.defaultView.addEventListener('pageshow',event=>{if(event.persisted)resume();});
document.defaultView.addEventListener('focus',resume);
if(!activeProject())refresh();
syncSelection();
