import {execFileSync} from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { parseStatus, UnsettledError, unsettledText } from '../core/working-tree.mjs';

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:GIT_|ANTHROPIC_|OPENAI_|CODEX_|ACH_CODEX_)/i.test(k)));
Object.assign(env,{GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'',GIT_TERMINAL_PROMPT:'0',LC_ALL:'C.UTF-8'});
const outputLimit=8*1024*1024;
function execute(repo,args,options) {
  return execFileSync('git',['--no-pager','-c','core.fsmonitor=false','-c','core.quotepath=false','-C',repo,...args],{
    maxBuffer:outputLimit,timeout:30000,windowsHide:true,env,stdio:['pipe','pipe','pipe'],...options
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
function gitPath(dir, args) {
  return git(dir, ['rev-parse', ...args]).replace(process.platform === 'win32' ? /\r?\n$/ : /\n$/, '');
}

export function gitRoot(dir) {
  return realpathSync(gitPath(dir, ['--show-toplevel']));
}

// サブフォルダを指定しても、リポジトリのルートと Git 管理情報の場所を取得する。
// 以下の関数で使う c は、この関数が返すパスの組み合わせ。
export function context(dir) {
  let root;
  try {root=gitRoot(dir);}
  catch(e) {throw new Error('Git リポジトリを開けません: '+dir+'\n'+e.message,{cause:e});}
  const gd = gitPath(root, ['--absolute-git-dir']);
  return {root, dir:join(gd,'coding-change-review'),file:join(gd,'coding-change-review','state.json')};
}

export const diffArgs=['--no-ext-diff','--no-textconv','--ignore-submodules=none'];
const statusArgs=version=>['status','--porcelain='+version,'--untracked-files=all','--ignore-submodules=none'];
export function changed(c) {
  try {return git(c.root,statusArgs('v1')).trimEnd();}
  catch(e) {
    // 一覧が取得の上限を超えるほど多い場合も、読めた範囲から原因を示す。
    const text=e.cause?.code==='ENOBUFS'&&unsettled(c);
    if(text)throw new UnsettledError(stopped,text);
    throw e;
  }
}
// 止まる原因になるファイルの名前と直し方。なければ空文字を返す。利用者のファイルや除外設定は変更しない。
export function unsettled(c,options) {
  const {text,truncated}=gitHead(c.root,[...statusArgs('v2'),'-z'],outputLimit);
  const entries=parseStatus(truncated?text.slice(0,text.lastIndexOf('\0')+1):text);
  // 別の作業ツリーでは、除外ファイルは .git の中ではなく共通の管理領域にある。
  const exclude=entries.some(e=>e.kind==='untracked')?gitPath(c.root,['--git-path','info/exclude']):'';
  return unsettledText(entries,{...options,truncated,exclude:exclude==='.git/info/exclude'?undefined:exclude});
}
const blocking=status=>status.split('\n').some(l=>l && (l[1]!==' '||l[0]==='?'));
// 画面に残した案内を新しくするため、今も止まる原因だけを返す。なければ空文字を返す。
export function remaining(c,status) {
  return blocking(status)?unsettled(c)||'競合など、解決していない変更があります。Git の状態を確認してください。':'';
}
// 分析は止めず、次の操作で止まることを先に伝える。
export function unsettledCaution(c,status) {
  const files=blocking(status)&&unsettled(c);
  return files?{cautionFiles:files,caution:'分析は保存しました。ただし、次のファイルがあるため、このままでは送信内容の確認・取込・承認で止まります。\n\n'+files+'\n\n'+after(resume.analysis)}:{};
}
const stopped='Git に未登録のファイル、または編集後に未ステージのファイルがあるため、止めました。送信・適用はしていません。';
// 直した後の続け方。コミットするとステージの内容が変わり、以前の分析や計画とは一致しなくなる。
export const resume={
  analysis:['影響分析からやり直してください。','そのまま続けられます。'],
  whole:['意味照合からやり直してください。','もう一度送信内容を確認してください。'],
  proposal:['影響分析と実装依頼からやり直してください。','同じ変更案のまま続けられます。'],
  plan:['この計画では続けられません。archive <repo> --unfinished で保管し、計画を作り直してください。','同じ工程から続けられます。']
};
function after([restart,keep],moved=false) {
  return moved?'ほかに、以前の確認からコミットやステージの内容も変わっています。直した後　'+restart:
    '直した後　コミットした場合と .gitignore を変えた場合は、'+restart+'それ以外は、'+keep;
}
// 比較の基準として、現在のコミット、参照名、ステージ済みの内容を表す ID、変更一覧を記録する。
export function snapshot(c) {
  const head=git(c.root,['rev-parse','--verify','HEAD']).trim();
  const ref=git(c.root,['rev-parse','--symbolic-full-name','HEAD']).trim();
  const status=changed(c);
  const tree=git(c.root,['write-tree']).trim();
  return {head,ref,tree,status};
}
export function assertBase(c,s,next=resume.proposal) {
  // 計画開始時または前工程の適用直後と比較する。前工程でステージした変更は残っていてよい。
  // Git の変更一覧は先頭 2 文字がステージ側と作業側の状態。未ステージの変更や未追跡ファイルがあれば止める。
  // 適用済みの内容をコミットしただけなら tree は変わらないので、同じブランチで先に進んだコミットは許可する。
  // rev-list は、以前のコミットが現在の履歴に含まれていれば空になる。reset や amend で外れた場合は止める。
  const now=snapshot(c);
  const moved=now.ref!==s.base.ref||now.tree!==s.base.tree||
    (now.head!==s.base.head&&git(c.root,['rev-list','--max-count=1',s.base.head,'^'+now.head]).trim());
  const dirty=blocking(now.status);
  if(moved||dirty) {
    const text=dirty&&unsettled(c);
    if(text)throw new UnsettledError(stopped,text,after(next,moved));
    throw new Error('対象リポジトリが計画開始時または前工程の適用時から変わっています。適用していません。');
  }
}
