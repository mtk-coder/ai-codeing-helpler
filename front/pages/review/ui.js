import { api } from '/static/api/client.js';
import { renderMarkdown } from '/static/components/markdown.js';
import { el } from '/static/utils/dom.js';

const $=id=>document.getElementById(id);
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
async function refresh(clear=true){
  try{render(await api('/api/state'));if(clear)note('');}catch(e){proposed=null;$('apply').disabled=true;note(e.message,true);}
}
$('refresh').addEventListener('click',()=>{if(!busy)refresh();});
$('confirmed').addEventListener('change',()=>{$('apply').disabled=busy||!proposed||!$('confirmed').checked;});
$('apply').addEventListener('click',async()=>{
  if(busy||!proposed||!$('confirmed').checked)return;
  busy=true;$('apply').disabled=true;$('confirmed').disabled=true;
  try{
    const {applied}=await api('/api/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:proposed.id,hash:proposed.digest,approved:true})});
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
    try{
      const {diff,truncated}=await api('/api/diff/'+kind);
      $('current-diff').textContent=diff||'差分なし。未追跡ファイルは上の一覧に表示されます。';
      $('current-diff-label').textContent=(kind==='staged'?'ステージ済み':'未ステージ')+(truncated?'差分（先頭512 KiBのみ）':'差分');
      $('current-diff').hidden=false;
    }catch(e){note(e.message,true);}
  });
}
refresh();
