import { test } from 'node:test';
import assert from 'node:assert/strict';

// client.js は読み込み時にブラウザの URL からトークンを取得する。
async function loadClient(t, hash) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'location');
  globalThis.location = { hash };
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'location', previous);
    else delete globalThis.location;
  });
  const module = new URL('../../../front/api/client.js', import.meta.url);
  module.hash = hash;
  return (await import(module.href)).api;
}

test('client sends the dashboard token and reads JSON', async t => {
  const api = await loadClient(t, '#sample');
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/state');
    assert.equal(options.headers.Authorization, 'Bearer sample');
    return Response.json({ plan: null });
  });
  assert.deepEqual(await api('/api/state'), { plan: null });
});

test('client reads Markdown reports and propagates API errors', async t => {
  const api = await loadClient(t, '#sample');
  t.mock.method(globalThis, 'fetch', async path => path === '/api/report'
    ? new Response('# 変更サマリー')
    : Response.json({ error: '差分が更新されました' }, { status: 409 }));
  assert.equal(await api('/api/report'), '# 変更サマリー');
  await assert.rejects(api('/api/apply'), /差分が更新されました/);
});

test('未整理のファイルで止まったことを、ほかの409と区別して渡す', async t => {
  const api = await loadClient(t, '#sample');
  const bodies = [{ error: '案内', unsettled: true, files: '原因' }, { error: '版違い' }];
  t.mock.method(globalThis, 'fetch', async () => Response.json(bodies.shift(), { status: 409 }));
  await assert.rejects(api('/api/apply'), { message: '案内', status: 409, unsettled: true, files: '原因' });
  await assert.rejects(api('/api/apply'), error => error.message === '版違い' && !('unsettled' in error));
});

test('client stops before sending a request when the URL has no token', async t => {
  const api = await loadClient(t, '');
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  await assert.rejects(api('/api/state'), /URL/);
  assert.equal(request.mock.callCount(), 0);
});

test('旧チャットの指示POSTだけを専用経路に送り履歴と通常AI指示を維持する',async t=>{
 const api=await loadClient(t,'#local');
 const path='/api/ai-rules/instructions';
 t.mock.method(globalThis,'fetch',async url=>Response.json(url));
 globalThis.location.pathname='/implementation-chat';
 assert.equal(await api(path,{method:'POST'}),path+'?chat');
 assert.equal(await api(path+'?chat',{method:'POST'}),path+'?chat');
 assert.equal(await api(path+'?taskId=a'),path+'?taskId=a');
 assert.equal(await api('/api/implementation/apply',{method:'POST'}),'/api/implementation/apply');
 globalThis.location.pathname='/ai-rules.html';
 assert.equal(await api(path,{method:'POST'}),path);
});
