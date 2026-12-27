import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {createServer} from 'node:http';
import { parseJSON } from '../core/json.mjs';
import { reviewState, reviewDiff, summary } from '../services/review/summary.mjs';
import { apply } from '../services/review/apply.mjs';

const MAX_BODY = 4096;
const front = new URL('../../front/', import.meta.url);
// 公開するファイルだけを登録し、画面の URL と保存場所を分ける。
const pages = new Map([
  ['/', ['pages/review/review.html', 'text/html']],
  ['/ui.js', ['pages/review/ui.js', 'text/javascript']],
  ['/ui.css', ['pages/review/ui.css', 'text/css']],
  ['/shared/base.css', ['styles/base.css', 'text/css']],
  ['/static/api/client.js', ['api/client.js', 'text/javascript']],
  ['/static/components/markdown.js', ['components/markdown.js', 'text/javascript']],
  ['/static/utils/dom.js', ['utils/dom.js', 'text/javascript']]
]);

// serve の処理。自分の PC から接続するための URL を発行し、リクエストを待ち続ける。
export function server(c,port) {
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
      if(req.method==='GET' && pages.has(req.url)){
        const [file,type]=pages.get(req.url);
        return send(200,type+'; charset=utf-8',readFileSync(new URL(file,front)));
      }
      // 各 API では、URL の # 以降から client.js が取得したトークンを確認する。
      if(req.headers.authorization!=='Bearer '+token)return json(403,{error:'この画面をサーバーが表示した URL から開いてください。'});
      if(req.method==='GET'&&req.url==='/api/state')return json(200,reviewState(c));
      if(req.method==='GET'&&['/api/diff/staged','/api/diff/unstaged'].includes(req.url)){
        return json(200,reviewDiff(c,req.url.endsWith('/staged')));
      }
      if(req.method==='GET'&&req.url==='/api/report')return send(200,'text/markdown; charset=utf-8',summary(c));
      if(req.method==='POST'&&req.url==='/api/apply'){
        // 画面から変更を適用する唯一の入口。送信元、データ形式、明示的な承認を確認して apply() に渡す。
        if(req.headers.origin!==origin || !/^application\/json(?:;|$)/.test(req.headers['content-type']??''))return json(403,{error:'同じローカル画面から操作してください。'});
        let n=0; const chunks=[];
        for await(const x of req){n+=x.length;if(n>MAX_BODY)break;chunks.push(x);}
        if(n>MAX_BODY)return json(413,{error:'リクエストが長すぎます。'});
        const {id,hash,approved}=parseJSON(Buffer.concat(chunks).toString('utf8'));
        if(approved!==true||typeof id!=='string'||typeof hash!=='string')return json(400,{error:'明示的な承認が必要です。'});
        return json(200,{applied:apply(c,id,hash)});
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
}
