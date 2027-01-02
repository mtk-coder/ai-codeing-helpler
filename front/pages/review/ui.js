import { api } from '/static/api/client.js';
import { renderMarkdown } from '/static/components/markdown.js';
import { bindFold } from '/static/shared/fold.js';
import { signedText, signerNote } from '/static/shared/signoff.js';
import { el } from '/static/utils/dom.js';

const $=id=>document.getElementById(id);
for(const name of ['impact','flow','status','staged','unstaged','diff'])bindFold($(name+'-fold'),'review-'+name);
bindFold($('guide'),'review-guide');
// Git の一覧は1行1件。--stat は末尾に合計の行が付くため、ファイルの行だけを数える。
function showGit(id,text,known=true){
  $(id).textContent=text;
  const rows=text.split('\n').filter(line=>id==='status'?line.trim():/ \| /.test(line));
  $(id+'-count').textContent=known?rows.length+'件':'';
}
let proposed=null;
let gitSelection;
const gitWarning='Git の承認先が未確認または一致しません。プロジェクト管理で Git ルートを確認し、再読込してください。';
let busy=false;
function note(message,error=false){$('message').textContent=message;$('message').classList.toggle('danger',error);}
// 止まった案内は、窓を移っても残す。再確認のたびに原因だけを今の状態に置き換える。
const kept={};
let remaining='';
// フォーカスだけでは、一部が見えている長い案内の続きが画面の外に残る。
function showNotice(id){
  $(id).tabIndex=-1;
  $(id).focus();
  $(id).scrollIntoView?.({block:'nearest'});
}
function keepNotice(id,text,files,target,plan){
  const at=text.indexOf(files);
  kept[id]={...target,plan,before:text.slice(0,at),after:text.slice(at+files.length)};
}
// 直した後の続け方は、原因がなくなっても次の操作まで残す。案件や計画が変わったら捨てる。
function keptNotice(id,plan){
  const row=kept[id];
  if(!row)return;
  if(!matchesGit(row)||row.plan!==plan){delete kept[id];return;}
  return remaining?row.before+remaining+row.after:'止まる原因のファイルはなくなりました。'+row.after;
}
const labels={waiting:'未提案',proposed:'承認待ち',applied:'適用済み'};
// Git は日本語のファイル名を "\346\227\245" のような UTF-8 の 8 進表記にすることがある。表示時だけ元の文字に戻す。
function readablePath(line){
  return line.replace(/\\\\|(?:\\[23][0-7]{2})+/g,escaped=>{
    if(escaped==='\\\\')return escaped;
    try{return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(escaped.slice(1).split('\\'),n=>parseInt(n,8)));}
    catch{return escaped;}
  });
}
// 別の時点の承認の名前を当てはめない。名前を残す前の工程は日時だけを示す。
function appliedText(plan,step){
  const signed=plan.signoffs?.[step.id];
  return signedText(signed&&signed.at===step.appliedAt?signed:{at:step.appliedAt});
}
// 表示用の要約だけを渡す。承認情報と入力欄は既存の処理が管理する。
function dashboard(model){
  const steps=model?.plan?.steps??[];
  const waiting=steps.filter(step=>step.status==='proposed').length;
  $('flow-count').textContent=model&&gitSelection?steps.length+'件':'';
  $('flow-note').textContent=gitSelection&&waiting?'承認待ち '+waiting+'件':'';
  const detail=model && gitSelection && {
    plan:model.plan?.title,
    steps:steps.map(step=>({
      id:step.id,title:step.position+'. '+step.title,status:step.status,label:labels[step.status]||step.status,
      fields:[['観点',step.perspective],['理由',step.reason],['確認方法（計画）',step.verify],
        ...(step.status==='applied'?[['承認・適用した日時',appliedText(model.plan,step)]]:[])]
    })),
    applied:steps.filter(step=>step.status==='applied').length,
    pending:steps.find(step=>step.status==='proposed')?.title,
    changed:Boolean(model.summary.status)
  };
  // React 未導入時だけ同じデータを従来の DOM で表示する。
  if(document.dispatchEvent(new document.defaultView.CustomEvent('ach:dashboard',{detail,cancelable:true}))){
    const flow=$('flow');flow.replaceChildren();
    for(const step of detail?.steps??[]){
      const card=el('li',undefined,step.status);
      const dl=el('dl');
      for(const [name,value] of step.fields)dl.append(el('dt',name),el('dd',value));
      card.append(el('h4',step.title),el('span',step.label,'chip'),dl);
      flow.append(card);
    }
  }
}
function render(model){
  const {activeProjectId,gitRoot}=model;
  gitSelection=typeof gitRoot==='string'&&gitRoot.trim()&&
    (activeProjectId===null||typeof activeProjectId==='string'&&activeProjectId.length>0)?
    {activeProjectId,gitRoot}:null;
  $('git-summary').textContent=gitSelection?'Git ルート · '+gitRoot:gitWarning;
  $('cli-target').textContent=$('git-summary').textContent;
  if(project&&(gitSelection?.activeProjectId!==project.projectId||gitRoot!==project.gitRoot)){
    clearProject();
    $('impl-message').textContent=gitWarning;
  }
  const p=model.plan;
  $('guide').hidden=!p?.description;
  renderMarkdown($('description'),p?.description);
  $('title').textContent=p?p.title:'まだ計画がありません。CLI の start で計画を作成できます。';
  proposed=p?.steps.find(s=>s.status==='proposed')||null;
  // 承認対象は工程と一緒に表示した値に固定し、送信直前の再取得で更新しない。
  if(proposed){
    const {activeProjectId,gitRoot,selectionRevision}=model;
    proposed={...proposed,approval:{activeProjectId,gitRoot,selectionRevision}};
  }
  $('review').hidden=!proposed;
  $('cli-signer').replaceChildren(...(proposed?[signerNote(document,model.signer)]:[]));
  $('confirmed').checked=false;
  $('apply').disabled=true;
  const proposal=$('proposal');proposal.replaceChildren();
  if(proposed){
    proposal.append(el('h3',proposed.title),el('pre',proposed.stat),el('p','SHA-256: '+proposed.digest,'hash'));
    const diff=el('pre',undefined,'diff');diff.tabIndex=0;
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
  for(const id of ['status','staged','unstaged']){
    const text=model.summary[id];
    showGit(id,gitSelection?text||'':text||'なし',Boolean(gitSelection));
    if(!text)$(id).textContent='なし';
  }
}
let stateRequest=0;
let diffRequest=0;
async function refresh(clear=true){
  reviewState();
  const request=++stateRequest;
  $('confirmed').checked=false;
  $('apply').disabled=true;
  proposed=null;
  dashboard(null);
  gitSelection=null;
  try{
    const model=await api('/api/state',{cache:'no-store'});
    if(request!==stateRequest)return false;
    diffRequest++;
    render(model);
    dashboard(model);
    remaining=model.unsettled;
    if(clear){
      const text=keptNotice('message',proposed?.digest);
      note(text??'',Boolean(text&&remaining));
    }
    return true;
  }catch(e){
    if(request!==stateRequest)return false;
    diffRequest++;
    $('cli-target').textContent=$('git-summary').textContent=gitWarning;
    proposed=null;$('apply').disabled=true;$('review').hidden=true;
    for(const id of ['status','staged','unstaged'])showGit(id,'未確認',false);
    $('current-diff').hidden=true;$('current-diff-label').textContent='';
    approvalLocked=true;
    if(project)showChange();
    note('Git 状態は未確認です。'+e.message,true);
    return false;
  }
}
$('refresh').onclick=$('refresh-git').onclick=()=>{if(!busy)refresh();};
$('confirmed').addEventListener('change',()=>{$('apply').disabled=busy||!gitSelection||!proposed||!$('confirmed').checked;});
$('apply').addEventListener('click',async()=>{
  if(busy||!gitSelection||!proposed||!$('confirmed').checked)return;
  // 送信可否だけを判定し、表示時の承認情報を変更しない。
  const displayed=gitSelection;
  const plan=proposed.digest;
  // 理由は押した場所から離れて出るため、止まったときは見える位置へ移す。
  const stop=async error=>{
    if(error.files)keepNotice('message',error.message,error.files,displayed,plan);
    note(error.message,true);
    await refresh(false);
    showNotice('message');
  };
  delete kept.message;
  busy=true;
  $('apply').disabled=true;
  try{
    const current=await api('/api/projects',{cache:'no-store'});
    if(displayed!==gitSelection||!$('confirmed').checked)return;
    if(!matchesGit(current)||nav.dataset.projectState!=='ready'||
      (activeProject()||null)!==displayed.activeProjectId)throw new Error(gitWarning);
  }catch(e){
    if(displayed===gitSelection)await stop(e);
    return;
  }finally{busy=false;}
  busy=true;$('apply').disabled=true;$('confirmed').disabled=true;
  try{
    const {applied}=await api('/api/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...proposed.approval,id:proposed.id,hash:proposed.digest,approved:true})});
    note('適用しました: '+applied);await refresh(false);
  }catch(e){await stop(e);}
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
      const {diff,truncated,activeProjectId,gitRoot}=await api('/api/diff/'+kind);
      if(request!==diffRequest)return;
      if(!matchesGit({activeProjectId,gitRoot}))
        throw new Error(gitWarning);
      $('current-diff').textContent=diff||'差分なし。未追跡ファイルは上の一覧に表示されます。';
      $('current-diff-label').textContent=(kind==='staged'?'ステージ済み':'未ステージ')+(truncated?'差分（先頭512 KiBのみ）':'差分');
      $('diff-count').textContent=(diff.match(/^diff --git /gm)??[]).length+'ファイル';
      $('current-diff').hidden=false;
      $('diff-fold').open=true;
    }catch(e){
      if(request===diffRequest)$('current-diff-label').textContent=e.message;
    }
  });
}
$('projects').href='/projects'+location.hash;
$('tasks-link').href='/tasks'+location.hash;
$('rules-link').href='/ai-rules.html'+location.hash;
const query=new URLSearchParams(location.search);
const requestedTasks=query.getAll('taskId');
let manualChecklist=false;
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
function matchesGit(target){
  return gitSelection&&target?.activeProjectId===gitSelection.activeProjectId&&target.gitRoot===gitSelection.gitRoot;
}
// CLI の工程と区別し、選択中のタスクの最新提案だけを案内する。
function reviewState(state='unknown'){
  nav.dataset.review=state;
  nav.dispatchEvent(new document.defaultView.Event('ach:review'));
}
function describeChange(change){
  if(approvalLocked||!project||!taskId()||project.projectId!==activeProject()||
    gitSelection?.activeProjectId!==project.projectId||gitSelection.gitRoot!==project.gitRoot)return reviewState();
  if(!change)return reviewState('empty');
  const analysis=project.impacts[taskId()];
  if(change.taskId!==taskId()||!change.impact?.id||change.impact.id!==analysis?.id||
    change.impact.root!==project.gitRoot||analysis.root!==project.gitRoot||
    !Array.isArray(change.approvals)||change.blockedReason)return reviewState();
  if(change.status==='proposed')return reviewState(change.approvals.length?'partial':'pending');
  const last=change.approvals.at(-1);
  const confirmed=change.status==='applied'&&change.id&&change.digest&&
    project.changes.findLast(row=>row.taskId===taskId())===change&&
    !project.changes.some(row=>row.taskId===taskId()&&row.status==='proposed')&&
    change.approvals.every(a=>a.changeId===change.id&&a.digest&&a.blocks?.length)&&
    last?.digest===change.digest&&change.blocks?.length&&last.blocks.length===change.blocks.length&&
    change.blocks.every(b=>b.id&&last.blocks.some(item=>item.id===b.id))&&
    !last.pendingBlockIds?.length;
  reviewState(confirmed?'approved':'unknown');
}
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
  if(!matchesGit(current)||(project&&project.gitRoot!==current.gitRoot)){
    gitSelection=null;
    $('apply').disabled=true;
    $('confirmed').checked=false;
    $('cli-target').textContent=$('git-summary').textContent=gitWarning;
    clearProject();
    throw new Error(gitWarning);
  }
  resyncRequested=false;
  return current.gitRoot;
}
function syncSelection(){
  // 切替 POST より前に選択を破棄し、旧リクエストの応答による再表示も防ぐ。
  selectionVersion++;
  stateRequest++;
  diffRequest++;
  gitSelection=null;
  proposed=null;
  dashboard(null);
  $('review').hidden=true;
  $('apply').disabled=true;
  $('confirmed').checked=false;
  $('cli-target').textContent=$('git-summary').textContent='Git ルートを確認しています。';
  $('current-diff').hidden=true;
  if(nav.dataset.projectState==='ready'&&!activeProject())refresh();
  lastSelection=null;
  // ファイル選択や別ウィンドウからの復帰でもナビは loading を通知する。
  // 同じ対象の再確認中だけ入力欄を非表示で保持し、承認の選択は必ず破棄する。
  if(nav.dataset.projectState==='loading' && project && !$('impl-work').inert){
    draft={gitRoot:project.gitRoot,projectId:project.projectId,taskId:taskId(),instruction:$('instruction').value,
      checklist:$('checklist').value,manualChecklist,item:$('item').value};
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
    const option=el('option',label(row));option.value=row.id;
    if(id==='task'&&row.planId)option.dataset.planId=row.planId;
    return option;
  }));
}
function impactText(report){
  return report?[
    '直接変更  '+(report.scope==='all'&&!report.direct.length?'すべてのファイル':report.direct.map(t=>(t.newFile?'新規 ':'')+t.file+' '+t.symbols.join(', ')).join(' / ')),
    '関連機能候補  '+report.features.join(', '),
    '見直す資料  '+report.documents.join(', '),
    'テスト候補  '+report.tests.join(', '),
    'リスク '+report.risk+'  '+report.reasons.join(' / '),
    '参照関係（文字列検索による候補）',
    ...report.edges.map(e=>e.from+':'+e.line+' → '+e.to+'  '+e.reference)
  ].join('\n'):'未分析';
}
// 閉じていても、やり直しが必要な分析とリスクは見出しで分かるようにする。
function showImpact(report){
  const moved=Boolean(report)&&report.root!==project.gitRoot;
  $('impact').textContent=moved?
    '以前の分析は承認先が異なります。現在の Git ルートで再分析してください。':impactText(report);
  $('impact-count').textContent=report&&!moved?'参照関係 '+report.edges.length+'件':'';
  $('impact-note').textContent=moved?'承認先が異なります・再分析が必要':report?'リスク '+report.risk:'';
  $('impact-note').classList.toggle('attention',moved);
}
function runImplementation(action,focus){
  if($('impl-work').inert)return;
  // 共通ナビは、選択欄を作り直す間の移動を待つ。
  return nav.selectionReady=execute(action,focus);
}
async function execute(action,focus){
  const version=selectionVersion;
  const panel=$('impl-work');
  panel.inert=true;$('load-project').disabled=true;
  const message=$('impl-message');
  const target=gitSelection;
  // focus を渡すのは利用者の操作だけ。操作を始めたら前の案内を捨てる。
  if(focus)delete kept['impl-message'];
  message.classList.remove('danger');
  message.textContent='確認中…';
  try{
    const result=await action();
    message.textContent=result?.text??result;
    if(result?.files)keepNotice('impl-message',result.text,result.files,target);
    if(result?.focus)focus=result.focus;
  }
  catch(error){
    message.textContent=error.message;
    if(error.files)keepNotice('impl-message',error.message,error.files,target);
    message.classList.add('danger');
    if(focus)focus='impl-message';
  }finally{
    panel.inert=false;$('load-project').disabled=!activeProject();
    if(pendingSelection)readSelection();
    else if(version!==selectionVersion)message.textContent=switchMessage;
    else if(focus){
      if(focus==='blocks-title')document.dispatchEvent(new document.defaultView.CustomEvent('ach:workflow',{detail:'blocks'}));
      if(focus==='impl-message')showNotice(focus);
      else $(focus).focus();
    }
  }
}
async function sendImplementation(action,data){
  reviewState();
  const version=selectionVersion;
  if(!project||!taskId())throw new Error(switchMessage);
  const id=project.projectId;
  // 表示した提案の選択情報を固定する。直前の再照合では置き換えない。
  const target=['apply','reject'].includes(action)?{selectionRevision:project.selectionRevision,gitRoot:project.gitRoot}:{};
  await verifySelection(version,id);
  checkSelection(version,id);
  const result=await api('/api/implementation/'+action,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({projectId:id,taskId:taskId(),...data,...target})});
  await verifySelection(version,id);
  return result;
}
// 採用しないと判断したことだけを残す。変更案もファイルも変えず、後から承認もできる。
function rejection(change,signed,ids){
  const box=el('div',undefined,'rejection');
  const state=el('p');
  state.id='reject-state';
  state.tabIndex=-1;
  box.append(el('h4','採用しない場合'),state);
  const last=signed?.rejections[0];
  if(last&&last.digest===change.digest){
    state.textContent='この内容は却下として記録済みです。変更案は残るため、後から承認もできます。';
    return box;
  }
  state.textContent='却下した日時と名前だけを記録します。変更案とファイルは変わらず、後から承認もできます。';
  const button=el('button','却下として記録');
  button.onclick=()=>runImplementation(async()=>{
    if(approvalLocked||!button.isConnected)return '対象を再確認してください。';
    const result=await sendImplementation('reject',{changeId:change.id,digest:change.digest});
    project.signoffs={...project.signoffs,[result.id]:result.signoffs};
    // 変更案は変わらないため、選んだブロックも残す。
    showChange(change,ids);
    return {text:'却下として記録しました。',focus:'reject-state'};
  },'impl-message');
  box.append(button);
  return box;
}
function showChange(change,chosen=new Set()){
  describeChange(change);
  const panel=$('ai-review');panel.replaceChildren();
  if(approvalLocked){
    panel.append(el('p','承認するにはプロジェクトを再読込してください。','danger'));
    return;
  }
  const blockedBy=project.tasks.find(t=>t.id===taskId())?.blockedBy??[];
  if(blockedBy.length){
    panel.append(el('p','未完了の先行タスク ID: '+blockedBy.join(', ')+'。完了後にプロジェクトを読み込んでください。','danger'));
  }
  if(!change){panel.append(el('p','提案なし。手順4で結果または差分を登録してください。'));return;}
  panel.append(el('p',change.id+' / '+(labels[change.status]??change.status)+' / SHA-256 '+change.digest,'hash'),
    el('p',change.instruction.ai+' · '+change.checklist.title),el('pre',change.instruction.instruction));
  if(change.resultId)panel.append(el('p','指示 '+change.instructionId+' / AI 結果 '+change.resultId,'hash'));
  panel.append(el('h4','この提案の影響分析'),el('pre',impactText(change.impact)));
  const signed=project.signoffs?.[change.id];
  for(const [i,approval] of change.approvals.entries())
    panel.append(el('p','承認・適用済み '+signedText(signed?.approvals[i]??{at:approval.appliedAt})+'：'+approval.blocks.map(b=>b.reason).join(' / ')));
  for(const row of signed?.rejections??[])
    panel.append(el('p','却下の記録 '+signedText(row)+(row.digest===change.digest?'':'（以前の内容）')));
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
  for(const block of panel.querySelectorAll('pre.diff'))block.tabIndex=0;
  if(change.resultId&&diffs.length!==change.blocks.length){
    panel.append(el('p','差分と変更理由の件数が一致しません。','danger'));
    return;
  }
  if(!change.impact?.id||change.impact.id!==project.impacts[taskId()]?.id){
    panel.append(el('p','最新の影響分析で再提案してください。','danger'));
    return;
  }
  if(change.impact.root!==project.gitRoot||project.impacts[taskId()].root!==project.gitRoot){
    panel.append(el('p',gitWarning+' 承認先を変更した場合は再分析して再提案してください。','danger'));
    return;
  }
  if(change.resultId&&change.blockedReason){
    panel.append(el('p','適用済みの履歴を確認し、残りを再分析して新しい AI 結果で再提案してください。','danger'));
    return;
  }
  if(blockedBy.length)return;
  panel.append(el('p','承認先 · '+project.name+' / '+project.gitRoot));
  const button=el('button','選択分を承認してステージ','primary');
  const count=el('p');
  count.setAttribute('role','status');
  const ids=new Set(change.blocks.map(b=>b.id).filter(id=>chosen.has(id)));
  button.disabled=!ids.size;
  const updateCount=()=>{count.textContent=change.blocks.length+' ブロック中 '+ids.size+' 件を選択'+(ids.size?'':'。承認するブロックを1件以上選択してください。');};
  updateCount();
  for(const [index,block] of change.blocks.entries()){
    const label=el('label');
    const input=el('input');input.type='checkbox';input.checked=ids.has(block.id);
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
      return error.files?{text:error.message+'\n\n承認するブロックは選び直してください。',files:error.files}:error.message;
    }
    project.changes=project.changes.map(r=>r.id===result.id?result:r);
    project.signoffs={...project.signoffs,[result.id]:result.signoffs};
    if(!await refresh(false))return '適用済みですが Git 状態は未確認です。プロジェクトを再読込してください。';
    if(!project)throw new Error(switchMessage);
    await verifySelection(selectionVersion,project.projectId);
    approvalLocked=false;
    showChange(result);
    return result.status==='applied'?'すべて適用しました':'選択分を適用しました。残りは承認待ちです。';
  },'impl-message');
  panel.append(count,signerNote(document,project.signer),button,rejection(change,signed,ids));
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
  const instruction=project.instructions.find(i=>i.id===$('instruction').value);
  $('prompt').textContent=instruction?.instruction??'指示なし';
  const policy=instruction?.policy;
  $('policy').textContent=policy?
    '許可 '+policy.allowedPaths.join('、')+' ／ 禁止 '+(policy.deniedPaths.join('、')||'なし')+
    ' ／ 上限 '+policy.maxFiles+' ファイル・'+policy.maxLines+' 行':
    '規約を確認できません。AI 指示・規約でこのタスクの指示を記録して再読込してください。';
}
function showChecklist(){
  const table=project.checklists.find(c=>c.id===$('checklist').value);
  options('item',table?.items??[],i=>i.text);
  if(manualChecklist&&table)$('checklist-note').textContent='今回のみ手動指定。タスクの設定は変更しません。';
  else if(manualChecklist)$('checklist-note').textContent='手動指定が未選択または無効です。観点表を選び直してください。';
  proposalRequirements();
}
function selectChecklist(restore){
  const link=project.taskChecklists?.find(row=>row.taskId===taskId()&&row.purpose==='implementation');
  // API の URL をそのまま遷移先にせず、認証フラグメントは同一画面群にだけ渡す。
  const planId=project.tasks.find(row=>row.id===taskId())?.planId;
  const params=new URLSearchParams({taskId:taskId(),purpose:'implementation',projectId:project.projectId,view:'tables'});
  if(planId)params.set('planId',planId);
  $('settings-link').href='/inspection?'+params+location.hash;
  $('tasks-link').href=planId?'/tasks?'+new URLSearchParams({projectId:project.projectId,planId,taskId:taskId()})+location.hash:'/tasks'+location.hash;
  options('checklist',[{id:'',title:'観点表を選択'},...project.checklists],c=>c.title);
  const linked=['auto','manual'].includes(link?.source)&&project.checklists.some(c=>c.id===link.checklistId);
  manualChecklist=restore&&draft.manualChecklist;
  $('checklist').value=manualChecklist?draft.checklist:linked?link.checklistId:'';
  const source=linked?(link.source==='auto'?'自動選択':'タスクで手動指定'):'未設定';
  $('checklist-note').textContent=source+'。'+(link?.reason??'紐付けを確認できません。')+
    (linked?'':'タスクに設定して再読込するか、今回使う表を手動で選んでください。');
  showChecklist();
  if(restore&&draft.checklist===$('checklist').value)$('item').value=draft.item;
}
// 再読込では AI 結果の選択を外す。選び直すまで、外れたことと選び直す場所を示す。
let dropped=null;
function reselectText(){
  if(dropped&&($('ai-result').value||dropped.projectId!==project.projectId||dropped.gitRoot!==project.gitRoot||
    dropped.taskId!==taskId()||project.changes.some(c=>c.resultId===dropped.resultId)))dropped=null;
  if(!dropped)return '';
  const row=project.aiResults?.find(r=>r.resultId===dropped.resultId&&r.taskId===dropped.taskId);
  const instruction=project.instructions.find(i=>i.id===row?.instructionId&&i.taskId===row.taskId);
  const lead='画面を読み直したため、AI 結果の選択が外れました。';
  if(!instruction||row.analysisId!==project.impacts[dropped.taskId]?.id)
    return lead+'選んでいた結果は、今の影響分析では取り込めません。「変更案の登録」の手順4で、使える結果を確認してください。';
  return lead+'取り込むには、「変更案の登録」の'+
    (instruction.id===$('instruction').value?'':'手順3で AI 指示「'+instruction.ai+' '+instruction.id+'」を選び、')+
    '手順4「この指示の AI 成功結果」で「'+row.ai+' '+row.resultId+'」を選び直してください。';
}
function showReselect(){
  const text=reselectText();
  // 同じ文を書き直すと、入力のたびに読み上げられる。
  if($('reselect').textContent!==text)$('reselect').textContent=text;
  return text;
}
function proposalRequirements(){
  if(!project||!taskId())return;
  const missing=[];
  const analyzed=project.impacts[taskId()]?.id&&project.impacts[taskId()].root===project.gitRoot;
  const targetCount=$('targets').value.trim().split('\n').length;
  const validTargets=Boolean($('targets').value.trim())&&targetCount<=25;
  $('analysis-note').textContent=!validTargets&&(!analyzed||targetCount>25)?
    '対象ファイルを1〜25行入力して「影響を分析」を押してください。':'';
  $('analyze').disabled=!validTargets;
  if(!analyzed)missing.push('手順2で影響分析を実行してください。');
  if(!project.instructions.find(i=>i.id===$('instruction').value)?.policy)
    missing.push('手順3で規約付きの AI 指示を選択してください。');
  if(!$('item').value)missing.push('実装観点表と項目を選択してください。項目がなければ観点表に追加してください。');
  $('missing').textContent=missing.join(' ');
  const file=$('patch-file').files[0];
  const manual=[];
  if(!file?.size||file.size>512*1024)manual.push('空でない512 KiB 以下の差分を選択してください。');
  if(!$('reasons').value.trim())manual.push('ブロックごとに変更内容と理由を入力してください。');
  $('manual-note').textContent=manual.join(' ');
  const reselect=showReselect();
  $('result-note').textContent=$('ai-result').value?'':$('ai-result').querySelector('option[value]:not([value=""]):enabled')?
    reselect||'使用する成功結果を選択してください。':'取込可能な結果がありません。最新の分析で AI 指示の成功結果を記録するか、手動登録してください。';
  $('propose-ai').disabled=missing.length>0||manual.length>0;
  $('import-result').disabled=missing.length>0||!$('ai-result').value;
}
function clearInputs(){
  $('targets').defaultValue=$('targets').value='';$('reasons').defaultValue=$('reasons').value='';$('patch-file').value='';
}
function showTask(restore=false){
  reviewState();
  if(!project)return;
  const id=taskId();
  $('task-work').hidden=!id;
  $('task-note').textContent=id?'':'指定タスクが無効か、現在のプロジェクトにありません。プロジェクトを確認してタスクを選び直してください。';
  if(!restore)clearInputs();
  if(!id){
    $('ai-review').replaceChildren();
    return;
  }
  options('instruction',project.instructions.filter(i=>i.taskId===id),i=>i.ai+' '+i.id);
  if(restore)$('instruction').value=draft.instruction;
  selectChecklist(restore);
  draft=null;
  showInstruction();
  showImpact(project.impacts[id]);
  showChange(project.changes.findLast(r=>r.taskId===id));
  showConflicts();
}
// 意味照合で見つかった矛盾を、実装チャットと同じ部品で示す。
let conflictPanel;
const chatLink=()=>'/implementation-chat?'+new URLSearchParams({projectId:project.projectId,taskId:taskId()});
async function showConflicts(){
  const scope={projectId:project.projectId,taskId:taskId()};
  $('conflict-link').href=chatLink()+location.hash;
  try{
    conflictPanel??=import('/static/shared/conflicts.js').then(({mountConflicts})=>mountConflicts($('conflicts'),{recheckHref:()=>chatLink()+'&recheck=1'}));
    await (await conflictPanel).load(scope);
  }catch{
    conflictPanel=undefined;
  }
}
function clearProject(keepDraft=false){
  reviewState();
  if(project&&$('ai-result').value)
    dropped={projectId:project.projectId,gitRoot:project.gitRoot,taskId:taskId(),resultId:$('ai-result').value};
  $('reselect').textContent='';
  project=null;
  approvalLocked=true;
  $('impl-work').hidden=true;
  $('project-name').textContent='';
  $('settings-link').removeAttribute('href');
  $('tasks-link').href='/tasks'+location.hash;
  for(const id of ['task-note','git-target','policy','checklist-note'])$(id).textContent='';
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
  const latest=implementation.value;
  checkSelection(version,latest.projectId);
  $('project-name').textContent=latest.name+' · '+latest.projectId;
  if(!confirmed.value||request!==stateRequest)
    throw new Error('Git 状態は未確認です。プロジェクト管理で Git ルートを確認してプロジェクトを再読込してください。');
  const inspection=await api('/api/inspection?projectId='+encodeURIComponent(latest.projectId),{cache:'no-store'}).catch(()=>null);
  if(inspection?.projectId===latest.projectId&&Array.isArray(inspection.taskChecklists)){
    latest.taskChecklists=inspection.taskChecklists;
    if(Array.isArray(inspection.checklists))
      latest.checklists=latest.checklists.filter(table=>inspection.checklists.some(t=>t.id===table.id));
  }
  if(!gitSelection)throw new Error(gitWarning);
  const currentRoot=await verifySelection(version,latest.projectId);
  if(latest.gitRoot!==currentRoot||!Number.isSafeInteger(latest.selectionRevision)||latest.selectionRevision<0)
    throw new Error(gitWarning);
  checkSelection(version,latest.projectId);
  if(!latest.tasks.every(task=>Array.isArray(task.blockedBy)))throw new Error('先行タスクの状態を確認できません。');
  if(['projectId','planId'].some(key=>query.getAll(key).length>1) ||
     (query.has('projectId') && query.get('projectId')!==latest.projectId) ||
     (query.has('planId') && !latest.tasks.some(t=>t.id===requestedTasks[0]&&t.planId===query.get('planId'))))
    throw new Error('指定案件・計画と一致しません。タスク管理から開き直してください。');
  project=latest;
  if(draft && (draft.gitRoot!==project.gitRoot || draft.projectId!==project.projectId || !project.tasks.some(t=>t.id===draft.taskId))){
    draft=null;
    clearInputs();
  }
  $('git-target').textContent='確認済みの Git ルート · '+project.gitRoot;
  options('task',project.tasks,t=>t.title+' / '+t.id+' / '+(t.stepId??'手動タスク'));
  const selected=lastSelection?.projectId===project.projectId?lastSelection.taskId:
    requestedTasks.length===1?requestedTasks[0]:requestedTasks.length?'':null;
  if(selected!==null)$('task').value=project.tasks.some(t=>t.id===selected)?selected:'';
  if(draft)$('task').value=draft.taskId;
  approvalLocked=!project.tasks.length;
  showTask(Boolean(draft));$('impl-work').hidden=approvalLocked;
}
function readSelection(){
  pendingSelection=false;
  return runImplementation(async()=>{
    await loadProject();
    if($('reselect').textContent)$('reselect').scrollIntoView?.({block:'nearest'});
    return keptNotice('impl-message')??
      (project.tasks.length?'タスクと承認先を確認してください。':'タスクがありません。タスク管理で登録してください。');
  });
}
$('load-project').onclick=readSelection;
$('task').onchange=()=>{
  showTask();
  document.dispatchEvent(new document.defaultView.Event('ach:selection'));
};
$('instruction').onchange=()=>{showInstruction();proposalRequirements();};
$('checklist').onchange=()=>{manualChecklist=true;showChecklist();};
for(const id of ['targets','reasons','patch-file'])$(id).oninput=proposalRequirements;
$('item').onchange=proposalRequirements;
$('analyze').onclick=()=>runImplementation(async()=>{
  const targets=$('targets').value.trim().split('\n').map(line=>{
    const [file,names='']=line.split('\t');
    const newFile=file.startsWith('+ ');
    return {file:newFile?file.slice(2):file,newFile,symbols:names.split(',').map(s=>s.trim()).filter(Boolean)};
  });
  const report=await sendImplementation('impact',{targets});
  $('targets').defaultValue=$('targets').value;
  project.impacts[taskId()]={...report,root:project.gitRoot};
  showImpact(project.impacts[taskId()]);
  $('impact-fold').open=true;
  // 分析し直した後は、以前の結果を選び直す必要がない。
  dropped=null;
  showResults();
  showChange(project.changes.findLast(r=>r.taskId===taskId()));
  const text='影響候補を確認してください。';
  // 次の操作で止まる原因があるときは、分析結果より先に案内を読めるようにする。
  return report.caution?{text:text+'\n\n'+report.caution,files:report.cautionFiles,focus:'impl-message'}:text;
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
  if(approvalLocked||$('propose-ai').disabled)throw new Error('プロジェクトと入力内容を再確認してください。');
  const file=$('patch-file').files[0];
  if(!file||file.size>512*1024)throw new Error('512 KiB 以下の差分を選択してください。');
  const patch=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
  const annotations=$('reasons').value.trim().split('\n').map(reason=>({reason,itemId:$('item').value}));
  const change=await sendImplementation('propose',{patch,instructionId:$('instruction').value,checklistId:$('checklist').value,annotations});
  $('reasons').defaultValue=$('reasons').value;
  $('patch-file').value='';
  project.changes.push(change);showChange(change);
  // 手動で登録したら、以前の AI 結果を選び直す必要がない。
  dropped=null;
  proposalRequirements();
  return '提案を保存しました。変更前（−）と変更後（＋）を確認してください。';
},'blocks-title');
document.addEventListener('ach:project-state',syncSelection);
function resume(){
  if(!project||$('impl-work').inert)return;
  const version=selectionVersion;
  const id=project.projectId;
  runImplementation(async()=>{
    await verifySelection(version,id);
    return keptNotice('impl-message')??(project.tasks.length?'対象を再確認しました。':'タスクがありません。');
  });
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)resume();});
document.defaultView.addEventListener('pageshow',event=>{if(event.persisted)resume();});
document.defaultView.addEventListener('focus',resume);
syncSelection();
if(!nav.dataset.projectState)refresh();
