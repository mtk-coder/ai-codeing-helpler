import {execFileSync} from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:GIT_|ANTHROPIC_|OPENAI_|CODEX_|ACH_CODEX_)/i.test(k)));
Object.assign(env,{GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'',GIT_TERMINAL_PROMPT:'0',LC_ALL:'C.UTF-8'});
function execute(repo,args,options) {
  return execFileSync('git',['--no-pager','-c','core.fsmonitor=false','-c','core.quotepath=false','-C',repo,...args],{
    maxBuffer:8*1024*1024,timeout:30000,windowsHide:true,env,stdio:['pipe','pipe','pipe'],...options
  });
}
function failure(e) {
  const detail=String(e.stderr?.length?e.stderr:e.message).trim().slice(0,1500);
  return new Error('Git: '+detail,{cause:e});
}
// Git コマンドの共通窓口。実行結果を文字列で返し、失敗時は例外で処理を止める。
export function git(repo,args,input) {
  try {return execute(repo,args,{input,encoding:'utf8'});} catch(e) {throw failure(e);}
}
// 大きな出力の先頭だけを取得する。上限を超えたら Git を止め、そこまでの出力を返す。読み取り専用のコマンドに使う。
export function gitHead(repo,args,limit) {
  let bytes;
  try {bytes=execute(repo,args,{maxBuffer:limit+1});}
  catch(e) {
    if(e.code!=='ENOBUFS'||!(e.stdout?.length>limit))throw failure(e);
    bytes=e.stdout;
  }
  const truncated=bytes.length>limit;
  // stream:true により、上限で途中まで切れた文字は出力に含めない。
  return {text:new TextDecoder().decode(bytes.subarray(0,limit),{stream:truncated}),truncated};
}
// パス末尾の空白も名前の一部。Git が付けた行末だけを除く。
function gitPath(dir, flag) {
  return git(dir, ['rev-parse', flag]).replace(process.platform === 'win32' ? /\r?\n$/ : /\n$/, '');
}

export function gitRoot(dir) {
  return realpathSync(gitPath(dir, '--show-toplevel'));
}

// サブフォルダを指定しても、リポジトリのルートと Git 管理情報の場所を取得する。
// 以下の関数で使う c は、この関数が返すパスの組み合わせ。
export function context(dir) {
  let root;
  try {root=gitRoot(dir);}
  catch(e) {throw new Error('Git リポジトリを開けません: '+dir+'\n'+e.message,{cause:e});}
  const gd = gitPath(root, '--absolute-git-dir');
  return {root, dir:join(gd,'coding-change-review'),file:join(gd,'coding-change-review','state.json')};
}

export const diffArgs=['--no-ext-diff','--no-textconv','--ignore-submodules=none'];
export function changed(c) {
  return git(c.root,['status','--porcelain=v1','--untracked-files=all','--ignore-submodules=none']).trimEnd();
}
// 比較の基準として、現在のコミット、参照名、ステージ済みの内容を表す ID、変更一覧を記録する。
export function snapshot(c) {
  const head=git(c.root,['rev-parse','--verify','HEAD']).trim();
  const ref=git(c.root,['rev-parse','--symbolic-full-name','HEAD']).trim();
  const status=changed(c);
  const tree=git(c.root,['write-tree']).trim();
  return {head,ref,tree,status};
}
export function assertBase(c,s) {
  // 計画開始時または前工程の適用直後と比較する。前工程でステージした変更は残っていてよい。
  // Git の変更一覧は先頭 2 文字がステージ側と作業側の状態。未ステージの変更や未追跡ファイルがあれば止める。
  // 適用済みの内容をコミットしただけなら tree は変わらないので、同じブランチで先に進んだコミットは許可する。
  // rev-list は、以前のコミットが現在の履歴に含まれていれば空になる。reset や amend で外れた場合は止める。
  const now=snapshot(c);
  if(now.ref!==s.base.ref||now.tree!==s.base.tree||
    (now.head!==s.base.head&&git(c.root,['rev-list','--max-count=1',s.base.head,'^'+now.head]).trim())||
    now.status.split('\n').some(l=>l && (l[1]!==' '||l[0]==='?'))) {
    throw new Error('対象リポジトリが計画開始時または前工程の適用時から変わっています。適用していません。');
  }
}
