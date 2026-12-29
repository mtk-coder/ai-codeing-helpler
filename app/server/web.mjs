import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {createServer} from 'node:http';
import { handle as projects } from './projects.mjs';
import { readProjects } from '../storage/projects.mjs';
import { parseJSON } from '../core/json.mjs';
import { reviewState, reviewDiff, summary } from '../services/review/summary.mjs';
import { apply } from '../services/review/apply.mjs';

const MAX_BODY = 4096;
const MAX_DESIGN_UPDATE = 4224;
const MAX_INSPECTION_BODY = 5 * 1024 * 1024;
const largeInputs=new Set(['/api/implementation/impact','/api/implementation/propose','/api/implementation/apply']);

function existingDocument(c,body){
  if(body?.action!=='update'||typeof body.id!=='string'||!body.id.trim())return false;
  const project=readProjects(c).projects.find(p=>p.id===body.projectId);
  return project?.documents?.some(doc=>doc.id===body.id);
}

// ルート名は固定し、未導入の機能だけをスキップする。
const handlers=new Map([['projects',projects],['related',projects]]);
for(const name of ['security','inspection','tasks','design','implementation','knowledge','ai-rules','ai-settings','consistency','testing']){
 const file=new URL('./'+name+'.mjs',import.meta.url);
 if(existsSync(file))handlers.set(name,async args=>(await import(file.href)).handle(args));
}
const front = new URL('../../front/', import.meta.url);
// 公開するファイルだけを登録し、画面の URL と保存場所を分ける。
const pages = new Map([
  ['/shared/nav.js', ['layouts/nav.js', 'text/javascript']],
  ['/shared/nav.css', ['styles/nav.css', 'text/css']],
  ['/static/components/project-selector.js', ['components/project-selector.js', 'text/javascript']],
  ['/ai-rules.html', ['../app/public/ai-rules.html', 'text/html']],
  ['/ai-rules.js', ['../app/public/ai-rules.js', 'text/javascript']],
  ['/', ['pages/review/review.html', 'text/html']],
  ['/ui.js', ['pages/review/ui.js', 'text/javascript']],
  ['/ui.css', ['pages/review/ui.css', 'text/css']],
  ['/shared/base.css', ['styles/base.css', 'text/css']],
  ['/static/api/client.js', ['api/client.js', 'text/javascript']],
  ['/static/components/markdown.js', ['components/markdown.js', 'text/javascript']],
  ['/static/utils/dom.js', ['utils/dom.js', 'text/javascript']]
]);
for (const name of ['projects', 'inspection', 'knowledge', 'design', 'tasks', 'security', 'testing', 'consistency', 'ai-settings']) {
  const dir = 'pages/' + name;
  pages.set('/' + name, [dir + '/' + name + '.html', 'text/html']);
  pages.set('/static/' + dir + '/ui.js', [dir + '/ui.js', 'text/javascript']);
  pages.set('/static/' + dir + '/ui.css', [dir + '/ui.css', 'text/css']);
}

function availablePages() {
  return [...pages]
    .filter(([, [file, type]]) => type === 'text/html' && existsSync(new URL(file, front)))
    .map(([path]) => path);
}


// serve の処理。自分の PC から接続するための URL を発行し、リクエストを待ち続ける。
export function server(c,port,routes=handlers,applyChange=apply) {
  if(!Number.isInteger(port)||port<0||port>65535)throw new Error('ポート番号は 0〜65535 の整数で指定してください。');
  const token=randomBytes(32).toString('hex');
  const host='127.0.0.1';
  const srv=createServer(async(req,res)=>{
    const origin='http://'+host+':'+srv.address().port;
    const send=(status,type,body)=>{res.writeHead(status,{
      'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff',
      'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'referrer-policy':'no-referrer','cross-origin-resource-policy':'same-origin'
    });res.end(body);};
    const json=(status,data)=>send(status,'application/json; charset=utf-8',JSON.stringify(data));
    if(req.headers.host!==host+':'+srv.address().port || req.headers['sec-fetch-site']==='cross-site')return json(403,{error:'許可されていない接続です。'});
    try {
      if(req.method==='GET' && pages.has(req.url)&&existsSync(new URL(pages.get(req.url)[0],front))){
        const [file,type]=pages.get(req.url);
        return send(200,type+'; charset=utf-8',readFileSync(new URL(file,front)));
      }
      // 各 API では、URL の # 以降から client.js が取得したトークンを確認する。
      if(req.headers.authorization!=='Bearer '+token)return json(403,{error:'この画面をサーバーが表示した URL から開いてください。'});
      if(req.method==='GET'&&req.url==='/api/pages')return json(200,availablePages());
      if(req.method==='GET'&&req.url==='/api/state')return json(200,reviewState(c));
      if(req.method==='GET'&&['/api/diff/staged','/api/diff/unstaged'].includes(req.url)){
        return json(200,reviewDiff(c,req.url.endsWith('/staged')));
      }
      if(req.method==='GET'&&req.url==='/api/report')return send(200,'text/markdown; charset=utf-8',summary(c));
      const method=req.method;
      const url=new URL(req.url,origin);
      const name=/^\/api\/([^/]+)(?:\/|$)/.exec(url.pathname)?.[1];
      const handle=routes.get(name);
      const applying=req.url==='/api/apply';
      let body;
      if(method==='POST'&&(applying||handle)){
        if(req.headers.origin!==origin || !/^application\/json(?:;|$)/.test(req.headers['content-type']??''))return json(403,{error:'同じローカル画面から操作してください。'});
        // action は JSON の解析後に確定するため、検査以外は下で元の受信バイト数を再確認する。
        const security=url.pathname==='/api/security';
        const design=url.pathname==='/api/design';
        let limit=MAX_BODY;
        if(security)limit=MAX_INSPECTION_BODY;
        if(design)limit=MAX_DESIGN_UPDATE;
        if(largeInputs.has(url.pathname))limit=2*1024*1024;
        let n=0; const chunks=[];
        for await(const x of req){n+=x.length;if(n>limit)return json(413,{error:'リクエストが長すぎます。'});chunks.push(x);}
        try {
          body=parseJSON(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return json(400,{error:'JSONの形式が不正です。'});
        }
        if(n>MAX_BODY && ((security && body?.action!=='inspect') || (design && !existingDocument(c,body)))){
          return json(413,{error:'リクエストが長すぎます。'});
        }
        if(applying){
          const {id,hash,approved}=body;
          if(approved!==true||typeof id!=='string'||typeof hash!=='string')return json(400,{error:'明示的な承認が必要です。'});
          return json(200,{applied:applyChange(c,id,hash,body)});
        }
      }
      if(handle&&(method==='GET'||method==='POST')){
        const result=await handle({c,method,url,body});
        if(result!==undefined)return json(200,result);
      }
      return json(404,{error:'見つかりません。'});
    } catch(e){return json(409,{error:e.message});}
  });
  srv.on('error',e=>{
    const reason={EADDRINUSE:'使用中です',EACCES:'使用する権限がありません'}[e.code];
    console.error(reason?'ポート '+port+' は'+reason+'。別の番号を指定するか、省略して自動で選んでください。':'サーバーを起動できません: '+e.message);
    process.exitCode=1;
  });
  srv.listen(port,host,()=>console.log('Dashboard: http://'+host+':'+srv.address().port+'/#'+token));
  return srv;
}
