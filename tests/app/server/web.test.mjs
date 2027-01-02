import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, launch } from '../../helpers/review.mjs';

test('review page serves its styles and scripts without an API token', async (t) => {
  const { repo } = setup(t);
  const { url } = await launch(t, repo);
  const request = (path) => fetch(new URL(path, url));
  const html = await (await request('/review')).text();
  assert.match(html, /承認してこの工程を適用/);
  for (const path of ['/shared/base.css', '/ui.css']) {
    assert.ok(html.includes('href="' + path + '"'));
    const css = await request(path);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /^text\/css/);
  }
  const js = await (await request('/ui.js')).text();
  assert.match(js, /approved:true/);
  for (const path of [
    '/static/api/client.js',
    '/static/components/markdown.js',
    '/static/utils/dom.js',
  ]) {
    const module = await request(path);
    assert.equal(module.status, 200);
    assert.match(module.headers.get('content-type'), /^text\/javascript/);
  }
});

import { once } from 'node:events';
import { availablePages, server } from '../../../app/server/web.mjs';

test('非同期APIの応答と個別の本文上限', async (t) => {
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.split('Dashboard: ')[1]);
  });
  const handler = async ({ url, body }) => {
    if (url.pathname.endsWith('/missing')) return;
    if (url.pathname.endsWith('/error')) throw new Error('失敗');
    return { size: body.length };
  };
  const srv = server(
    {},
    0,
    new Map([
      ['implementation', handler],
      ['tasks', handler],
    ]),
  );
  t.after(() => srv.close());
  await once(srv, 'listening');
  const post = (path, size) =>
    fetch(new URL('/api/' + path, base), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + base.hash.slice(1),
        Origin: base.origin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify('x'.repeat(size - 2)),
    });
  for (const path of [
    'implementation/impact',
    'implementation/propose',
    'implementation/apply',
    'tasks',
    'implementation/other',
    'apply',
  ]) {
    const max =
      path === 'tasks'
        ? 16777216
        : ['apply', 'implementation/other'].includes(path)
          ? 4096
          : 2 * 1024 * 1024;
    assert.equal((await post(path, max)).status, path === 'apply' ? 400 : 200);
    assert.equal((await post(path, max + 1)).status, 413);
  }
  assert.equal((await post('tasks/missing', 2)).status, 404);
  assert.equal((await post('tasks/error', 2)).status, 409);
});

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('不正なJSONの内容をHTTP応答やサーバー出力に含めない', async (t) => {
  const { repo } = setup(t);
  const cli = fileURLToPath(new URL('../../../app/review.mjs', import.meta.url));
  const child = spawn(process.execPath, [cli, 'serve', repo], {
    env:{...process.env,HOME:repo,USERPROFILE:repo},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      output += chunk;
    });
  const signal = AbortSignal.timeout(10000);
  while (!output.includes('Dashboard: ')) await once(child.stdout, 'data', { signal });
  const url = new URL(output.split('Dashboard: ')[1].split('\n')[0].trim());
  const marker = 'DUMMY_X';
  for (const path of ['/api/projects', '/api/apply']) {
    const response = await fetch(new URL(path, url), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + url.hash.slice(1),
        Origin: url.origin,
        'Content-Type': 'application/json',
      },
      body: marker,
    });
    const text = await response.text();
    assert.equal(text.includes(marker), false);
    assert.equal(response.status, 400);
    assert.deepEqual(JSON.parse(text), { error: 'JSONの形式が不正です。' });
  }
  const closed = once(child, 'close', { signal });
  child.kill();
  await closed;
  assert.equal(output.includes(marker), false);
});
test('セキュリティ検査だけJSON本文を5 MiBまで受け付ける', async (t) => {
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.split('Dashboard: ')[1]);
  });
  let calls = 0;
  const srv = server(
    {},
    0,
    new Map([
      [
        'security',
        ({ body }) => {
          calls++;
          return { chars: body.blocks[0].code.length };
        },
      ],
    ]),
  );
  t.after(() => srv.close());
  await once(srv, 'listening');
  const post = (text, path = '/api/security', origin = base.origin) =>
    fetch(new URL(path, base), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + base.hash.slice(1),
        Origin: origin,
        'Content-Type': 'application/json',
      },
      body: text,
    });
  const json = (action, code) =>
    JSON.stringify({ action, blocks: [{ path: '確認.js', startLine: 1, code }] });
  const text = json('inspect', 'あ'.repeat(4100));
  assert.equal((await post(text, undefined, 'https://outside.example')).status, 403);
  assert.equal((await post(text, '/api/security/other')).status, 413);
  const result = await post(text);
  assert.equal(result.status, 200);
  assert.equal((await result.json()).chars, 4100);
  for (const action of ['inspect', 'create', 'Inspect', undefined, ['inspect']]) {
    const max = action === 'inspect' ? 5242880 : 4096;
    const source = json(action, '日本語');
    for (const delta of [-1, 0, 1]) {
      // 末尾の空白も生の本文に含める。再シリアライズ後のサイズではない。
      const raw = source.padEnd(source.length + max + delta - Buffer.byteLength(source));
      assert.equal(Buffer.byteLength(raw), max + delta);
      const before = calls;
      const response = await post(raw);
      assert.equal(response.status, delta > 0 ? 413 : 200);
      assert.equal(calls, before + (delta > 0 ? 0 : 1));
    }
  }
});

import { existsSync, cpSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
test('登録画面だけクエリ付きで開き、専用JSは導入時だけ公開する', async (t) => {
  const { repo } = setup(t);
  const { url } = await launch(t, repo);
  const get = (path) => fetch(new URL(path, url));
  const task = 'TASK-00000000-0000-4000-8000-000000000001';
  const top = await get('/?taskId=' + task);
  assert.equal(top.status, 200);
  assert.equal(await top.text(), await (await get('/review')).text());
  for (const query of [
    'taskId=',
    'taskId=TASK-A',
    'taskId=' + task + '&taskId=' + task,
    'x=1',
    'x=1&taskId=' + task,
    'taskId=' + task + '&x=1',
    'taskId=' + task + '%0a',
    'workProjectId=PROJECT-a',
    'workTaskId=' + task + '&workTaskId=' + task,
    'workTaskId=' + task + '&x=1',
    'x=1&workTaskId=' + task,
    'workTaskId=' + task + '&taskId=' + task,
    'taskId=' + task + '&workTaskId=' + task,
  ])
    assert.equal((await get('/?' + query)).status, 403);
  // 作業中のタスクを持ち運ぶ指定では、実装支援ではなくダッシュボードを開く。
  const home = await (await get('/')).text();
  for (const query of [
    'workProjectId=PROJECT-a&workPlanId=PLAN-a&workTaskId=' + task,
    'workProjectId=PROJECT-a&workTaskId=' + task,
    'workTaskId=' + task,
  ]) {
    const res = await get('/?' + query);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), home);
  }
  const res = await get('/inspection?taskId=TASK-A&purpose=test');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), await (await get('/inspection')).text());
  for (const path of [
    '/api/inspection?taskId=A',
    '/unregistered?purpose=test',
    '/shared/nav.js?test',
    '/static/pages/projects/unknown.js',
  ])
    assert.equal((await get(path)).status, 403);
  for (const [route, file, type] of [
    ['/implementation-chat', 'pages/implementation-chat/implementation-chat.html', 'text/html'],
    [
      '/static/pages/implementation-chat/ui.js',
      'pages/implementation-chat/ui.js',
      'text/javascript',
    ],
    ['/static/pages/implementation-chat/ui.css', 'pages/implementation-chat/ui.css', 'text/css'],
    ['/shared/chat-approval.js', 'shared/chat-approval.js', 'text/javascript'],
  ]) {
    const response = await get(route);
    const installed = existsSync(new URL('../../../front/' + file, import.meta.url));
    assert.equal(response.status, installed ? 200 : 404);
    if (installed) assert.ok(response.headers.get('content-type').startsWith(type));
  }
  for (const file of ['setup.js', 'git-selection.js']) {
    const response = await get('/static/pages/projects/' + file);
    const installed = existsSync(new URL('../../../front/pages/projects/' + file, import.meta.url));
    assert.equal(response.status, installed ? 200 : 404);
    if (installed) assert.match(response.headers.get('content-type'), /javascript/);
  }
});
test('適用は検証後に照合用の本文を第4引数として渡す', async (t) => {
  let base, args;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.split('Dashboard: ')[1]);
  });
  const c = {};
  const srv = server(c, 0, new Map(), (...values) => {
    args = values;
    return true;
  });
  t.after(() => srv.close());
  await once(srv, 'listening');
  const send = (body) =>
    fetch(new URL('/api/apply', base), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + base.hash.slice(1),
        Origin: base.origin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  const body = { id: 'step', hash: 'hash', approved: true, expectedProjectId: 'project' };
  assert.equal((await send({ ...body, approved: false })).status, 400);
  assert.equal((await send({ ...body, id: 42 })).status, 400);
  assert.equal((await send({ ...body, hash: 'a'.repeat(4096) })).status, 413);
  assert.equal(args, undefined);
  assert.equal((await send(body)).status, 200);
  assert.deepEqual(args, [c, body.id, body.hash, body]);
  const displayed = { ...body, activeProjectId: 'p', gitRoot: 'C:/sample', selectionRevision: 13 };
  args = undefined;
  for (const invalid of [
    undefined,
    null,
    NaN,
    -1,
    1.2,
    '13',
    true,
    [],
    {},
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.equal((await send({ ...displayed, selectionRevision: invalid })).status, 409);
  }
  for (const invalid of [
    { gitRoot: '' },
    { activeProjectId: undefined },
    { activeProjectId: ' ' },
    { gitRoot: null },
  ]) {
    assert.equal((await send({ ...displayed, ...invalid })).status, 409);
  }
  assert.equal(args, undefined);
  assert.equal(
    (await send({ ...displayed, activeProjectId: null, selectionRevision: 0 })).status,
    200,
  );
  assert.equal(args[3].selectionRevision, 0);
  assert.equal((await send({ ...displayed, approved: false, selectionRevision: -1 })).status, 400);
  assert.equal((await send(displayed)).status, 200);
  assert.deepEqual(args, [c, body.id, body.hash, displayed]);
});

test('実装チャットの画面一覧にはHTML・JS・CSSが必要で承認部品は任意', () => {
  const assets = ['implementation-chat.html', 'ui.js', 'ui.css'];
  for (let mask = 0; mask < 8; mask++) {
    const files = assets.filter((file, i) => mask & (1 << i));
    const routes = availablePages((url) =>
      files.some((file) => url.pathname.endsWith('/pages/implementation-chat/' + file)),
    );
    assert.equal(routes.includes('/implementation-chat'), mask === 7);
  }
});

test('規約とテンプレートの保存のみ1 MiB、観点表16 MiB、対象外操作と割当は4096バイト', async (t) => {
  const { repo } = setup(t);
  const { url, request } = await launch(t, repo);
  const send = async (path, body, size, status = 200) => {
    const raw = JSON.stringify(body);
    const response = await request('/api/' + path, {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: raw + ' '.repeat(size ? size - Buffer.byteLength(raw) : 0),
    });
    assert.equal(response.status, status);
    return response.json();
  };
  const { activeProjectId: projectId } = await send('projects', {
    action: 'create',
    directory: repo,
    name: '試験',
  });
  const rules = 'ai-rules';
  const get = async (path) => (await request('/api/' + path)).json();
  const mb = 1024 * 1024;
  for (const kind of ['RULE', 'TEMPLATE']) {
    const data = { action: 'create', kind, projectId, title: '確認', text: '日本語'.repeat(8000) };
    data.text += 'x'.repeat(mb - Buffer.byteLength(JSON.stringify(data)));
    const saved = await send(rules, data, mb);
    assert.equal(saved.text, data.text);
    const update = {
      ...data,
      action: 'update',
      id: saved.id,
      text: data.text.replace('日本語', '同じ長'),
    };
    assert.equal(
      (await send(rules, update, mb + JSON.stringify({ id: saved.id }).length - 1)).text,
      update.text,
    );
    const before = await get(rules);
    for (const body of [data, update]) {
      const extra = body.id ? JSON.stringify({ id: body.id }).length - 1 : 0;
      await send(rules, { ...body, title: '超過' }, mb + extra + 1, 413);
    }
    assert.deepEqual(await get(rules), before);
  }
  for (const body of [
    { action: 'create' },
    { action: 'update', kind: ['RULE'] },
    { action: 'update', kind: 'rule' },
    { action: 'setTaskRules', kind: 'RULE' },
    { action: 'delete', kind: 'RULE' },
    { action: ['create'], kind: 'TEMPLATE' },
    { nested: { kind: 'RULE', action: 'create' } },
  ]) {
    await send(rules, body, 4096, 409);
    await send(rules, body, 4097, 413);
  }
  for (const size of [4096, 4097])
    await send(
      rules + '/instructions',
      { action: 'create', kind: 'RULE' },
      size,
      size === 4096 ? 409 : 413,
    );
  const table = {
    action: 'create',
    projectId,
    purpose: 'test',
    title: '表',
    items: [{ text: '確認'.repeat(4000) }],
  };
  const saved = await send('inspection', table, 16 * mb);
  assert.equal(saved.items[0].text, table.items[0].text);
  const edited = {
    action: 'update',
    projectId,
    purpose: 'test',
    title: '表',
    checklistId: saved.id,
    changes: [{ id: saved.items[0].id, text: '変更'.repeat(4000) }],
  };
  const changed = await send('inspection', edited, 16 * mb + 114);
  assert.equal(changed.items[0].text, edited.changes[0].text);
  const before = await get('inspection');
  await send('inspection', { ...edited, title: '超過' }, 16 * mb + 115, 413);
  await send(
    'inspection',
    { ...edited, changes: [...edited.changes, ...edited.changes] },
    16 * mb + 1,
    413,
  );
  await send('inspection', table, 16 * mb + 1, 413);
  assert.deepEqual(await get('inspection'), before);
});

test('GitHub画面の3部品を判定し、正規パスと認証・送信元を確認後だけAPIを呼ぶ', async (t) => {
  const { aux } = setup(t);
  const dir = join(aux, 'front/pages/github');
  mkdirSync(dir, { recursive: true });
  // 実サービスの実装はコピーせず、合成ハンドラだけで導入前後を確認する。
  cpSync(new URL('../../../app/', import.meta.url), join(aux, 'app'), {
    recursive: true,
    filter: (source) => !source.endsWith('github.mjs'),
  });
  const module = pathToFileURL(join(aux, 'app/server/web.mjs'));
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.split('Dashboard: ')[1]);
  });
  const start = async (stage) => {
    const { server } = await import(module.href + '?' + stage);
    const srv = server({}, 0);
    t.after(() => srv.close());
    await once(srv, 'listening');
    return srv;
  };
  const get = (path, options = {}) =>
    fetch(new URL(path, base), {
      ...options,
      headers: { Authorization: 'Bearer ' + base.hash.slice(1), ...options.headers },
    });
  await start('absent');
  assert.equal((await get('/api/github')).status, 404);
  assert.equal((await get('/github')).status, 404);
  const files = ['github.html', 'ui.js', 'ui.css'];
  for (let mask = 0; mask < 8; mask++) {
    files.forEach((file, i) => {
      const path = join(dir, file);
      if (mask & (1 << i)) writeFileSync(path, file);
      else if (existsSync(path)) unlinkSync(path);
    });
    const pages = await (await get('/api/pages')).json();
    assert.equal(pages.includes('/github'), mask === 7);
  }
  for (const [i, route] of [
    '/github',
    '/static/pages/github/ui.js',
    '/static/pages/github/ui.css',
  ].entries())
    assert.equal(await (await fetch(new URL(route, base))).text(), files[i]);
  writeFileSync(
    join(aux, 'app/server/github.mjs'),
    'let n=0;export const sessions=[];export function handle({method,url,body,session}){sessions.push(session);return {n:++n,method,path:url.pathname,body};}',
  );
  const first = await start('present');
  const post = (origin, headers = {}) =>
    get('/api/github/items', {
      method: 'POST',
      body: JSON.stringify({ session: 'external' }),
      headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
    });
  assert.equal((await fetch(new URL('/api/github', base))).status, 403);
  assert.equal(
    (await get('/api/github', { headers: { Origin: 'https://example.invalid' } })).status,
    403,
  );
  assert.equal((await post('https://example.invalid')).status, 403);
  assert.equal((await post(base.origin, { Authorization: 'invalid' })).status, 403);
  assert.equal((await post(base.origin, { 'Content-Type': 'text/plain' })).status, 403);
  for (const path of ['/api/github-other', '/api/github2', '/api/github%2Fitems'])
    assert.equal((await get(path)).status, 404);
  assert.deepEqual(await (await get('/api/github?x=1')).json(), {
    n: 1,
    method: 'GET',
    path: '/api/github',
  });
  assert.deepEqual(await (await post(base.origin)).json(), {
    n: 2,
    method: 'POST',
    path: '/api/github/items',
    body: { session: 'external' },
  });
  const { sessions } = await import(pathToFileURL(join(aux, 'app/server/github.mjs')).href);
  assert.equal(sessions[0], first);
  assert.equal(sessions[1], first);
  const second = await start('present');
  assert.equal((await get('/api/github?session=external')).status, 200);
  assert.equal(sessions[2], second);
  assert.notEqual(sessions[0], sessions[2]);
});

test('依頼自由文は4操作だけ1 MiBまで受け取り、上限超過や偽装では実行しない', async (t) => {
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.split('Dashboard: ')[1]);
  });
  const calls = [];
  const srv = server(
    {},
    0,
    new Map([
      [
        'ai-rules',
        ({ body }) => {
          calls.push(body);
          return { ok: true };
        },
      ],
    ]),
  );
  t.after(() => srv.close());
  await once(srv, 'listening');
  const send = async (body, expected, size, path = '/api/ai-rules/instructions') => {
    const raw = JSON.stringify(body);
    const before = calls.length;
    const response = await fetch(new URL(path, base), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + base.hash.slice(1),
        Origin: base.origin,
        'Content-Type': 'application/json',
      },
      body: raw + ' '.repeat(size ? size - Buffer.byteLength(raw) : 0),
    });
    assert.equal(response.status, expected);
    assert.equal(calls.length, before + (expected === 200 ? 1 : 0));
    if (expected === 200) assert.deepEqual(calls.at(-1), JSON.parse(raw));
  };
  const request = 'あ'.repeat(1800);
  for (const action of ['preview', 'record', 'providerPreview', 'send']) {
    for (const chatStage of ['providerPreview', 'send'].includes(action)
      ? ['compare', 'generate']
      : [undefined]) {
      const input = { action, request };
      if (chatStage) input.chatStage = chatStage;
      if (chatStage === 'generate')
        Object.assign(input, { comparisonId: '比較', candidateId: '候補' });
      await send(input, 200);
      await send(input, 200, 1048576);
      await send(input, 413, 1048577);
    }
  }
  for (const input of [
    { action: 'check' },
    { action: 'setTaskRules' },
    { action: ['preview'] },
    { action: 'preview', request: ['依頼'] },
    { action: 'record', request: '   ' },
    { action: 'send', request: undefined, nested: { request: '依頼' } },
  ]) {
    const body = { request: '短文', ...input };
    await send(body, 200, 4096);
    await send(body, 413, 4097);
  }
  await send({ action: 'preview', request }, 413, undefined, '/api/ai-rules/instructions/more');
});

test('ダッシュボードを分離し、作業別のURLを固定表から配信する',async t=>{
  const {repo}=setup(t);
  const {request}=await launch(t,repo);
  const {screens,route}=await import('../../../front/layouts/routes.js');
  const home=await (await request('/')).text();
  assert.match(home,/ダッシュボード/);
  assert.doesNotMatch(home,/id="apply"|id="implementation"/);
  for(const [path,entries] of screens){
    const html=await (await request(path)).text();
    for(const key of Object.keys(entries)){
      const response=await request(route(path,key));
      assert.equal(response.status,200);
      assert.equal(await response.text(),html);
    }
  }
  for(const path of ['/review/','/review%2Fgit','/unknown?view=cli','/static/layouts/routes.js?step=test']){
    assert.equal((await request(path)).status,404);
  }
});

test('2段目の登録は先に済ませ、ファイルが入るまで404とし、画面の一覧に出さない', async (t) => {
  const { repo } = setup(t);
  const { url, request } = await launch(t, repo);
  const installed = (file) => existsSync(new URL('../../../' + file, import.meta.url));
  for (const file of [
    'pages/design/versions.js',
    'pages/design/baselines.js',
    'pages/design/requirement-links.js',
    'pages/tasks/phase-decisions.js',
    'pages/traceability/requirements.js',
    'pages/ledger/ui.js',
    'pages/ledger/ui.css',
  ])
    assert.equal(
      (await fetch(new URL('/static/' + file, url))).status,
      installed('front/' + file) ? 200 : 404,
      file,
    );
  const page = installed('front/pages/ledger/ledger.html');
  assert.equal((await fetch(new URL('/ledger', url))).status, page ? 200 : 404);
  assert.equal(availablePages().includes('/ledger'), page);
  for (const name of ['baselines', 'phase-decisions', 'requirements', 'ledger']) {
    if (installed('app/server/' + name + '.mjs')) continue;
    const response = await request('/api/' + name, {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 404, name);
  }
});
