import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { state, save, locked, next } from '../../../app/storage/state.mjs';

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'review-state-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'data');
  return {root,dir,file:join(dir,'state.json')};
}

test('state reads the saved plan only for its original working tree', t => {
  const c=fixture(t);
  const plan={root:c.root,version:1,steps:[{status:'applied'},{status:'proposed'}]};
  assert.equal(state(c),null);
  locked(c,() => save(c,plan));
  assert.deepEqual(state(c),plan);
  assert.equal(next(plan),plan.steps[1]);
  assert.throws(() => state({...c,root:'other'}), /作業ツリー/);
});

test('locked rejects concurrent writes and releases the lock after errors', t => {
  const c=fixture(t);
  assert.throws(() => locked(c,() => locked(c,() => {})), /別の操作中/);
  assert.equal(locked(c,() => 'ready'),'ready');
});

test('locked recovers a lock left by a finished process but keeps unreadable locks', t => {
  const c=fixture(t);
  const lock=join(c.dir,'write.lock');
  mkdirSync(c.dir,{recursive:true});
  const {pid}=spawnSync(process.execPath,['-e','']);
  writeFileSync(lock,String(pid));
  assert.equal(locked(c,() => 'recovered'),'recovered');
  assert.deepEqual(readdirSync(c.dir),[]);
  writeFileSync(lock,'');
  assert.throws(() => locked(c,() => {}), /write\.lock/);
  assert.equal(existsSync(lock),true);
});

// 排他ロックの作成・削除のうち、指定した名前のファイルへの操作だけを、決めた回数だけ失敗させる。
function failing(t, kind, name, times, code='EPERM', before=() => {}) {
  const seen={count:0,times};
  const names=kind==='create'?['openSync','writeFileSync']:['unlinkSync'];
  const restore=names.map(key => {
    const original=fs[key];
    fs[key]=(path,...rest) => {
      const exclusive=kind==='remove'||rest.some(x => x==='wx'||x?.flag==='wx');
      if(typeof path==='string'&&basename(path)===name&&exclusive) {
        seen.count++;
        if(seen.count<=seen.times) {
          before(path);
          throw Object.assign(new Error(code+': operation not permitted, '+kind+' '+path),{code});
        }
      }
      return original(path,...rest);
    };
    return () => {fs[key]=original;};
  });
  syncBuiltinESMExports();
  t.after(() => {restore.forEach(fn => fn());syncBuiltinESMExports();});
  return seen;
}

for(const code of ['EPERM','EACCES','EBUSY'])
  test('locked は、ほかの処理がロックを消す瞬間に重なって作れなくても、少し待って続ける: '+code, t => {
    const c=fixture(t);
    const seen=failing(t,'create','write.lock',3,code);
    let runs=0;
    assert.equal(locked(c,() => ++runs),1);
    assert.equal(seen.count,4);
    assert.deepEqual(readdirSync(c.dir),[]);
  });

test('locked は、ロックを作れない状態が続くと、処理を始めずに権限の問題と元の理由を示す', t => {
  const c=fixture(t);
  const seen=failing(t,'create','write.lock',Infinity);
  let runs=0;
  const start=Date.now();
  assert.throws(() => locked(c,() => ++runs),error => {
    assert.doesNotMatch(error.message,/別の操作中/);
    assert.match(error.message,/^保存の準備に使うファイルを作成または削除できない/);
    assert.match(error.message,/権限/);
    assert.match(error.message,/EPERM.*write\.lock/);
    assert.equal(error.cause.code,'EPERM');
    return true;
  });
  assert.equal(runs,0);
  assert.equal(seen.count,21);
  assert.ok(Date.now()-start<2000);
  assert.deepEqual(readdirSync(c.dir),[]);
});

test('locked は、関係のない失敗ではやり直さない', t => {
  const c=fixture(t);
  const seen=failing(t,'create','write.lock',Infinity,'ENOSPC');
  assert.throws(() => locked(c,() => {}),{code:'ENOSPC'});
  assert.equal(seen.count,1);
});

test('locked は、自分のロックを消す瞬間に失敗しても、少し待って消す', t => {
  const c=fixture(t);
  failing(t,'remove','write.lock',3);
  assert.equal(locked(c,() => '保存済み'),'保存済み');
  assert.deepEqual(readdirSync(c.dir),[]);
  assert.throws(() => locked(c,() => {throw new Error('元の失敗');}),/元の失敗/);
});

test('locked は、ロックを消せない状態が続いても済んだ処理を失敗とせず、消せるようになれば次へ進む', async t => {
  const c=fixture(t);
  const lock=join(c.dir,'write.lock');
  const seen=failing(t,'remove','write.lock',Infinity);
  assert.equal(locked(c,() => '保存済み'),'保存済み');
  assert.equal(existsSync(lock),true);
  let runs=0;
  assert.throws(() => locked(c,() => ++runs),error =>
    !/別の操作中/.test(error.message)&&/EPERM/.test(error.message));
  assert.equal(runs,0);
  seen.times=0;
  assert.equal(locked(c,() => ++runs),1);
  assert.equal(existsSync(lock),false);
  // 次の保存がなくても、ほかのサーバーが待ち続けないよう後から消す。
  seen.times=Infinity;
  assert.throws(() => locked(c,() => {throw new Error('元の失敗');}),/元の失敗/);
  assert.equal(existsSync(lock),true);
  seen.times=0;
  for(let i=0;i<100&&existsSync(lock);i++)await wait(50);
  assert.equal(existsSync(lock),false);
});

test('locked は、消し直す間に別のプロセスが取ったロックを消さない', t => {
  const c=fixture(t);
  const other=String(process.ppid);
  failing(t,'remove','write.lock',1,'EPERM',path => writeFileSync(path,other));
  assert.equal(locked(c,() => '保存済み'),'保存済み');
  assert.equal(readFileSync(join(c.dir,'write.lock'),'utf8'),other);
  assert.throws(() => locked(c,() => {}),/別の操作中/);
});

for(const [kind,name] of [['create','write.lock.recover'],['remove','write.lock'],['remove','write.lock.recover']])
  test('locked は、異常終了で残ったロックを外す途中の一時的な失敗でもやり直す: '+kind+' '+name, t => {
    const c=fixture(t);
    mkdirSync(c.dir,{recursive:true});
    writeFileSync(join(c.dir,'write.lock'),String(spawnSync(process.execPath,['-e','']).pid));
    failing(t,kind,name,3);
    assert.equal(locked(c,() => 'recovered'),'recovered');
    assert.deepEqual(readdirSync(c.dir),[]);
  });

test('2つのプロセスが同時に保存しても、失敗は「別の操作中」だけで、成功と返した保存が残る', async t => {
  const c=fixture(t);
  mkdirSync(c.dir,{recursive:true});
  const file=join(c.dir,'count');
  writeFileSync(file,'0');
  const code=`
import { readFileSync, writeFileSync } from 'node:fs';
import { locked } from ${JSON.stringify(new URL('../../../app/storage/state.mjs',import.meta.url).href)};
const [dir,file]=process.argv.slice(1);
const other={};
let saved=0;
for(const end=Date.now()+2000;Date.now()<end;) {
  try {locked({dir},() => writeFileSync(file,String(Number(readFileSync(file,'utf8'))+1)));saved++;}
  catch(e){if(!/別の操作中/.test(e.message))other[e.message]=(other[e.message]??0)+1;}
}
console.log(JSON.stringify({saved,other}));`;
  const run=() => new Promise((resolve,reject) => {
    const child=spawn(process.execPath,['--input-type=module','-e',code,c.dir,file]);
    let out='',err='';
    child.stdout.on('data',x => {out+=x;});
    child.stderr.on('data',x => {err+=x;});
    child.on('close',status => status===0?resolve(JSON.parse(out)):reject(new Error(err)));
  });
  const results=await Promise.all([run(),run()]);
  for(const {saved,other} of results) {
    assert.deepEqual(other,{});
    assert.ok(saved>0);
  }
  assert.equal(Number(readFileSync(file,'utf8')),results[0].saved+results[1].saved);
  assert.deepEqual(readdirSync(c.dir),['count']);
});

test('locked は、ロックへ書き込めないとき、空のロックを残さず元の失敗を伝える', t => {
  const c=fixture(t);
  const original=fs.writeSync;
  const restore=() => {fs.writeSync=original;syncBuiltinESMExports();};
  t.after(restore);
  fs.writeSync=() => {throw Object.assign(new Error('ENOSPC: no space left on device'),{code:'ENOSPC'});};
  syncBuiltinESMExports();
  assert.throws(() => locked(c,() => {}),{code:'ENOSPC'});
  restore();
  assert.deepEqual(readdirSync(c.dir),[]);
  assert.equal(locked(c,() => 'ready'),'ready');
});
