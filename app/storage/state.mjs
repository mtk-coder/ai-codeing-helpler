import {randomBytes} from 'node:crypto';
import {readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync, existsSync} from 'node:fs';
import { join } from 'node:path';
import { parseJSON } from '../core/json.mjs';

// 保存済みの計画を読み込む。以下の s は工程一覧や比較用の Git 状態を含む計画データ。
export function state(c) {
  if(!existsSync(c.file)) return null;
  const s=parseJSON(readFileSync(c.file,'utf8'));
  if(s.version!==1||s.root!==c.root) throw new Error('この作業ツリーの計画ファイルではありません。');
  return s;
}
// 書き込み途中の JSON を画面側が読まないよう、一時ファイルを完成させてから置き換える。
export function save(c,s) {
  const tmp=join(c.dir,'.state-'+randomBytes(12).toString('hex'));
  writeFileSync(tmp,JSON.stringify(s,null,2)+'\n',{mode:0o600,flag:'wx',flush:true});
  try {renameSync(tmp,c.file);} catch(e) {unlinkSync(tmp); throw e;}
}
// ロックに記録したプロセスが終了済みか調べる。書きかけなどで番号を読めなければ、使用中として扱う。
function abandoned(lock) {
  try {
    const pid=Number(readFileSync(lock,'utf8'));
    if(!Number.isInteger(pid)||pid<=0)return false;
    process.kill(pid,0); // 0 は存在確認だけで、プロセスは止めない。
    return false;
  } catch(e) {return e.code==='ESRCH';}
}
// 異常終了で残ったロックを外す。同時に復旧しようとした別の処理の新しいロックを消さないよう、1 つずつ確認する。
function recover(lock) {
  if(!abandoned(lock))return;
  const guard=lock+'.recover';
  try {writeFileSync(guard,'',{flag:'wx',mode:0o600});}
  catch(e){if(e.code==='EEXIST')return;throw e;}
  try{if(abandoned(lock))unlinkSync(lock);}finally{unlinkSync(guard);}
}
// 同じ計画への同時書き込みを防ぐ。別の Git 操作やエディタによる編集は止められない。
export function locked(c, fn) {
  mkdirSync(c.dir,{recursive:true,mode:0o700});
  const lock=join(c.dir,'write.lock');
  recover(lock);
  try {writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600});}
  catch(e){if(e.code==='EEXIST')throw new Error('別の操作中です。やり直してください。他に操作していないのに続く場合は、次のファイルを削除してください: '+lock+'（'+lock+'.recover があればそれも削除）',{cause:e});throw e;}
  try{return fn();}finally{unlinkSync(lock);}
}

export function next(s) {return s.steps.find(x=>x.status!=='applied');}
