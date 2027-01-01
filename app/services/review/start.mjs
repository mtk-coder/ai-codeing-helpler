import { readFileSync } from 'node:fs';
import { changed, snapshot, unsettled } from '../../integrations/git.mjs';
import { UnsettledError } from '../../core/working-tree.mjs';
import { readInput } from '../../core/input.mjs';
import { parseJSON } from '../../core/json.mjs';
import { locked, save, state } from '../../storage/state.mjs';

function required(v, key, max=1200) {
  if(typeof v!=='string'||!v.trim()||v.length>max) throw new Error(key+' を 1〜'+max+' 文字で入力してください。');
  return v.trim();
}
// 計画の必須項目と工程 ID の重複を確認し、入力順に工程番号と初期状態を付ける。
export function plan(input) {
  if(!input || !Array.isArray(input.steps)||!input.steps.length||input.steps.length>25) throw new Error('工程は 1〜25 件です。');
  const seen=new Set();
  return {title:required(input.title,'計画名',150),steps:input.steps.map((s,i)=>{
    const id=required(s?.id,'工程ID',40);
    if(!/^[a-z0-9][a-z0-9-]*$/.test(id)||seen.has(id)) throw new Error('工程IDは一意の半角英数字・ハイフンです。');
    seen.add(id);
    return {id,title:required(s.title,'工程名',150),perspective:required(s.perspective,'観点',300),reason:required(s.reason,'理由'),verify:required(s.verify,'検証方法'),position:i+1,status:'waiting'};
  })};
}

// 既存の変更と計画の変更が混ざらないよう、変更がない状態から開始する。
export function start(c,pPath) {
  return locked(c,()=>{
    if(state(c))throw new Error('計画が存在します。完了済みなら archive で履歴を保管できます。');
    if(changed(c)) {
      const message='開始時はコミット済みで変更のない Git 作業ツリーが必要です。既存の変更は summary で確認できます。';
      const files=unsettled(c,{staged:true});
      if(files)throw new UnsettledError(message,files,'直した後　もう一度 start を実行してください。');
      throw new Error(message);
    }
    const text=readInput(pPath,'計画').toString('utf8');
    let input;
    try {input=parseJSON(text);}
    catch(e) {throw new Error('計画の JSON の書式が正しくありません: '+e.message,{cause:e});}
    const p=plan(input);
    // 同名の説明を計画と一緒に保存する。JSON 単体の計画も利用できる。
    if (/\.json$/i.test(pPath)) {
      try {
        p.description=readFileSync(pPath.slice(0,-5)+'.md','utf8').trim();
      } catch(error) {
        if(error.code!=='ENOENT')throw error;
      }
    }
    save(c,{...p,version:1,root:c.root,base:snapshot(c),createdAt:new Date().toISOString()});
    return p.title;
  });
}
