const token=location.hash.slice(1);

export async function api(path,options={}){
  if(!token)throw new Error('サーバーが表示した URL を末尾までコピーして開いてください。');
  // 旧チャットの JS が残っていても、通常の AI 指示として送信しない。
  if(location.pathname==='/implementation-chat'&&options.method==='POST'&&path==='/api/ai-rules/instructions')
    path+='?chat';
  const response=await fetch(path,{...options,headers:{...options.headers,Authorization:'Bearer '+token}});
  if(!response.ok){
    const data=await response.json();
    const error=new Error(data.error||'接続できませんでした。');
    error.status=response.status;
    if(data.unsettled)Object.assign(error,{unsettled:true,files:data.files});
    if(data.consultation)error.consultation=data.consultation;
    throw error;
  }
  return path.endsWith('/report')?response.text():response.json();
}
