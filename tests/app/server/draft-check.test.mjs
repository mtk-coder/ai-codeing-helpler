import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setup } from '../../helpers/review.mjs';
import { reply } from '../../helpers/ai-provider.mjs';
import { server } from '../../../app/server/web.mjs';
import { handle } from '../../../app/server/draft-check.mjs';
import { updateProjects, readProjects } from '../../../app/storage/projects.mjs';

test('下書きHTTPは確認番号を一度だけ受理し、切替・編集・不正応答を拒否する', async (t) => {
  const { repo, aux } = setup(t);
  const c = { root: repo, dir: aux };
  const original = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-draft-key';
  t.after(() => {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  });
  updateProjects(c, (db) => {
    db.projects = ['A', 'B'].map((id) => ({
      id,
      records: [],
      links: [],
      defaults: {},
      documents: [{ type: 'SPEC', id: 'SPEC-' + id, title: '元仕様', content: '条件' + id }],
    }));
    db.activeProjectId = 'A';
  });
  const toggle = (value) =>
    updateProjects(c, (db) => {
      db.projects[0].defaults.draftCheck = value;
    });
  const switchTo = (id) =>
    updateProjects(c, (db) => {
      db.activeProjectId = id;
    });
  let url;
  t.mock.method(console, 'log', (s) => {
    url = new URL(s.slice('Dashboard: '.length));
  });
  const http = fetch;
  const calls = [];
  let answer = { findings: [] };
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls.push(JSON.parse(options.body));
    return reply(answer);
  });
  const srv = server(c, 0);
  t.after(() => srv.close());
  await once(srv, 'listening');
  const path = new URL('/api/draft-check', url);
  const headers = {
    Authorization: 'Bearer ' + url.hash.slice(1),
    Origin: url.origin,
    'Content-Type': 'application/json',
  };
  const get = async () => (await http(path, { headers })).json();
  const draft = { kind: 'DESIGN', title: '入力', content: '下書き', sourceIds: ['SPEC-A'] };
  const input = { projectId: 'A', draft, provider: 'Claude', action: 'preview' };
  const post = async (data = {}, status = 200, opts = headers) => {
    const res = await http(path, {
      headers: opts,
      method: 'POST',
      body: JSON.stringify({ ...input, ...data }),
    });
    assert.equal(res.status, status);
    return res.json();
  };
  const prepare = async () => {
    input.version = (await get()).version;
    const first = await post();
    const next = await post({ action: 'providerPreview', confirmation: first.confirmation });
    assert.match(next.payload.messages[0].content, /条件A/);
    assert.doesNotMatch(JSON.stringify(next), /条件B|synthetic-draft-key/);
    return { action: 'send', approved: true, confirmation: next.confirmation };
  };
  assert.equal((await get()).enabled, false);
  await post({ version: (await get()).version }, 409);
  toggle(true);
  input.version = (await get()).version;
  await post({}, 403, { ...headers, Origin: 'https://example.invalid' });
  await post({}, 403, { ...headers, Authorization: '' });
  await post({ action: 'send', approved: true }, 409);
  for (const change of [
    { sourceIds: ['SPEC-B'] },
    { content: 'password=123' },
    { content: '長'.repeat(45000) },
  ])
    await post({ draft: { ...draft, ...change } }, 409);
  await post({ draft: { ...draft, content: '大'.repeat(350000) } }, 413);
  await post({ ...(await prepare()), approved: false }, 409);
  const rotated = await prepare();
  process.env.ANTHROPIC_API_KEY = 'synthetic-replacement';
  await post(rotated, 409);
  assert.equal(calls.length, 0);
  process.env.ANTHROPIC_API_KEY = 'synthetic-draft-key';
  const edited = await prepare();
  await post({ ...edited, draft: { ...draft, title: '別' } }, 409);
  await post(edited, 409);
  const old = await prepare();
  toggle(false);
  await post(old, 409);
  toggle(true);
  await post({ ...old, version: (await get()).version }, 409);
  const stale = await prepare();
  switchTo('B');
  switchTo('A');
  await post({ ...stale, version: (await get()).version }, 409);
  const changed = await prepare();
  updateProjects(c, (db) => {
    db.projects[0].documents[0].content += '更新';
  });
  await post(changed, 409);
  assert.equal(calls.length, 0);
  const before = readProjects(c);
  const approved = await prepare();
  assert.deepEqual(await post(approved), { findings: [] });
  await post(approved, 409);
  assert.equal(calls.length, 1);
  answer = { findings: [{ kind: 'missing' }] };
  await post(await prepare(), 409);
  assert.deepEqual(readProjects(c), before);
});

test('Codex隔離準備中の無効化と接続の変更は入力送信前に拒否', async (t) => {
  const { repo, aux } = setup(t);
  const c = { root: repo, dir: aux };
  updateProjects(c, (db) => {
    db.activeProjectId = 'P';
    db.projects = [{ id: 'P', defaults: { draftCheck: true }, records: [], links: [] }];
  });
  const url = new URL('http://localhost/api/draft-check');
  let session = 'one',
    calls = 0;
  let before = () => {};
  let during = () => {};
  const connection = {
    ticket: () => session,
    async send(reserve) {
      before();
      const { payload, validate } = reserve();
      calls++;
      during();
      assert.match(payload.text, /観点その2/);
      assert.throws(() => validate('{"findings":[{}],"findings":[]}'));
      return { result: { status: 'success', text: validate('{"findings":[]}') } };
    },
  };
  const { version } = await handle({ c, method: 'GET', url });
  const run = (action, confirmation) =>
    handle(
      {
        c,
        method: 'POST',
        url,
        body: {
          projectId: 'P',
          version,
          provider: 'Codex',
          draft: {
            kind: 'CHECKLIST',
            title: '確認',
            purpose: 'test',
            items: ['観点その1', '観点その2'],
          },
          approved: true,
          action,
          confirmation,
        },
      },
      { connection },
    );
  const prepare = async () =>
    (await run('providerPreview', (await run('preview')).confirmation)).confirmation;
  const old = await prepare();
  session = 'two';
  await assert.rejects(run('send', old));
  assert.deepEqual(await run('send', await prepare()), { findings: [] });
  // AIの処理中に変わった場合は、送信前に断った場合と区別できるように伝える。
  const ticket = await prepare();
  during = () => {
    session = 'three';
  };
  await assert.rejects(run('send', ticket), /^Error: AIへの送信は済んでいます/);
  during = () => {};
  before = () =>
    updateProjects(c, (db) => {
      db.projects[0].defaults.draftCheck = false;
    });
  await assert.rejects(
    run('send', await prepare()),
    (error) => !error.message.includes('送信は済んでいます'),
  );
  assert.equal(calls, 2);
});
