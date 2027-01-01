import {execFileSync, spawn} from 'node:child_process';
import {mkdtempSync, realpathSync, writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import readline from 'node:readline';
import {localFetch} from './local-fetch.mjs';
const script=fileURLToPath(new URL('../../app/review.mjs',import.meta.url));
// Windows の TEMP が 8.3 形式でも Git と同じ長いパスで作業先を渡す。
const fixture=()=>mkdtempSync(join(realpathSync.native(tmpdir()),'change-review-'));
const quiet={encoding:'utf8',stdio:['pipe','pipe','pipe']};
export const git=(repo,...args)=>execFileSync('git',['-C',repo,...args],quiet);
export const run=(repo,cmd,...args)=>execFileSync(process.execPath,[script,cmd,repo,...args],quiet);

export function setup(t, filename='note.txt', initial='initial\n'){
  const repo=fixture(),aux=fixture();
  // 大きな diff の出力を打ち切った直後は Windows で Git のロックが残ることがある。
  for(const dir of [repo,aux]){
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  }
  git(repo,'init','-q');
  git(repo,'config','core.autocrlf','false');
  const file=join(repo,filename);
  writeFileSync(file,initial);
  git(repo,'add','--',filename);
  git(repo,'-c','user.name=Test','-c','user.email=test@example.test','commit','-qm','initial');
  return {repo,aux,file};
}
export function planFile(dir, ids=['prepare','finish']){
  const path=join(dir,'plan.json');
  const steps=ids.map(id=>({id,title:id,perspective:'観点',reason:'明確な理由',verify:'確認手順'}));
  writeFileSync(path,JSON.stringify({title:'計画',steps}));
  return path;
}

export function patch(dir,repo,from,to,name='patch.diff',target='note.txt'){
  const file=join(repo,target);
  const path=join(dir,name);
  try {
    writeFileSync(file,to);
    writeFileSync(path,git(repo,'diff','--',target));
    return path;
  } finally {
    writeFileSync(file,from);
  }
}

export async function launch(t,repo){
  const p=spawn(process.execPath,[fileURLToPath(new URL('./fixture-server.mjs',import.meta.url)),repo],{env:{...process.env,HOME:repo,USERPROFILE:repo},stdio:['ignore','pipe','pipe']});
  t.after(()=>{p.kill();});
  const reader=readline.createInterface({input:p.stdout});
  const line=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Server could not start')),6000);
    reader.once('line',l=>{clearTimeout(timer);resolve(l);});
    p.once('error',err=>{clearTimeout(timer);reject(err);});
    p.once('exit',code=>{clearTimeout(timer);reject(new Error('Exit '+code));});
  });
  const url=new URL(line.split('Dashboard: ')[1]);
  const headers={Authorization:'Bearer '+url.hash.slice(1)};
  const request=(path,opts={})=>localFetch(new URL(path,url),{...opts,headers:{...headers,...opts.headers}});
  const apply=(id,hash,opts={})=>request('/api/apply',{method:'POST',
    headers:{Origin:url.origin,'Content-Type':'application/json',...opts.headers},
    body:JSON.stringify({id,hash,approved:opts.approved??true,activeProjectId:null,gitRoot:realpathSync(repo),selectionRevision:0})});
  return {url,request,apply};
}
