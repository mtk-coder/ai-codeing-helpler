const token=location.hash.slice(1);

export async function api(path,options={}){
  if(!token)throw new Error('サーバーが表示した URL を末尾までコピーして開いてください。');
  const response=await fetch(path,{...options,headers:{...options.headers,Authorization:'Bearer '+token}});
  if(!response.ok)throw new Error((await response.json()).error||'接続できませんでした。');
  return path.endsWith('/report')?response.text():response.json();
}
