import {randomBytes} from 'node:crypto';
import {closeSync, readFileSync, writeFileSync, writeSync, openSync, renameSync, unlinkSync, mkdirSync, existsSync} from 'node:fs';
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
// Windows では、ほかの処理がロックを消す瞬間や検査ソフトが開いている間に重なると、作成や削除が一時的に失敗する。
const temporary=e=>['EPERM','EACCES','EBUSY'].includes(e.code);
function retry(fn) {
  for(let i=0;;i++) {
    try {return fn();}
    catch(e) {
      if(i===20||!temporary(e))throw e;
      // 同期処理のまま待つ。続いても合計を短く抑え、サーバーのほかの操作を長く止めない。
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
    }
  }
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
  try {retry(()=>writeFileSync(guard,'',{flag:'wx',mode:0o600}));}
  catch(e){if(e.code==='EEXIST')return;throw e;}
  try{retry(()=>{if(abandoned(lock))unlinkSync(lock);});}finally{retry(()=>unlinkSync(guard));}
}
// やり直すのは、まだ何も作っていない「開く」処理だけにする。書けなければ、空のロックを残さない。
function acquire(lock) {
  const fd=retry(()=>openSync(lock,'wx',0o600));
  try {
    try {writeSync(fd,String(process.pid));} finally {closeSync(fd);}
  } catch(e) {
    try {retry(()=>unlinkSync(lock));} catch {/* 元の失敗を伝える */}
    throw e;
  }
}
// やり直す間に別のプロセスのロックへ替わっていれば消さないよう、毎回持ち主を確かめる。
function remove(lock) {
  try {if(readFileSync(lock,'utf8')===String(process.pid))unlinkSync(lock);}
  catch(e){if(e.code!=='ENOENT')throw e;}
}
// 消せずに残った自分のロック。次の操作の前に消す。操作がなくても、ほかのサーバーのために1秒ごとに試す。
const left=new Set();
function sweep(lock) {
  setTimeout(()=>{
    if(!left.has(lock))return;
    try {remove(lock);left.delete(lock);} catch {sweep(lock);}
  },1000).unref();
}
// 処理は済んでいるため、ロックを消せなくても失敗とはしない。
function release(lock) {
  try {retry(()=>remove(lock));}
  catch {left.add(lock);sweep(lock);}
}
// 同じ計画への同時書き込みを防ぐ。別の Git 操作やエディタによる編集は止められない。
export function locked(c, fn) {
  mkdirSync(c.dir,{recursive:true,mode:0o700});
  const lock=join(c.dir,'write.lock');
  try {
    if(left.has(lock)){retry(()=>remove(lock));left.delete(lock);}
    recover(lock);
    acquire(lock);
  } catch(e) {
    if(e.code==='EEXIST')throw new Error('別の操作中です。やり直してください。他に操作していないのに続く場合は、次のファイルを削除してください: '+lock+'（'+lock+'.recover があればそれも削除）',{cause:e});
    if(temporary(e))throw new Error('保存の準備に使うファイルを作成または削除できないため、操作を始めていません。保存先のフォルダに書き込む権限があるか、セキュリティソフトなどがファイルを使っていないかを確認し、やり直してください。（元の理由: '+e.message+'）',{cause:e});
    throw e;
  }
  try{return fn();}finally{release(lock);}
}

export function next(s) {return s.steps.find(x=>x.status!=='applied');}
