import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { handle } from '../../../app/server/branch-proposals.mjs';
import { server } from '../../../app/server/web.mjs';
import { createId } from '../../../app/core/trace.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import { reply } from '../../helpers/ai-provider.mjs';
import { mockCodex } from '../../helpers/codex.mjs';

const a = createId('TASK'),
  b = createId('TASK');
const input = { action: 'preview', projectId: 'A', planId: 'P', taskIds: [a, b], ai: 'Claude' };
const answer = {
  proposals: [
    {
      taskId: a,
      dependsOn: [],
      conflictTaskIds: [b],
      order: 1,
      branchName: 'feat/base',
      reason: '基盤',
      unknowns: ['対象ファイル'],
    },
    {
      taskId: b,
      dependsOn: [a],
      conflictTaskIds: [a],
      order: 2,
      branchName: 'feat/ui',
      reason: '基盤を利用',
      unknowns: [],
    },
  ],
};
const send = ({ previewId, confirmation }, base = input) => ({
  ...base,
  action: 'send',
  previewId,
  confirmation,
  approved: true,
});

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'branch-proposal-'));
  const c = { root: dir, dir };
  process.env.ANTHROPIC_API_KEY = 'synthetic-branch-key';
  t.after(() => {
    delete process.env.ANTHROPIC_API_KEY;
    rmSync(dir, { recursive: true, force: true });
  });
  const update = (fn) => updateProjects(c, (db) => fn(db.projects[0], db));
  update((_, db) => {
    db.activeProjectId = 'A';
    const task = {
      planId: 'P',
      title: '基盤',
      status: 'pending',
      dependsOn: [],
      checkpoint: '非公開メモ',
    };
    db.projects = [
      {
        id: 'A',
        records: [],
        links: [],
        defaults: {},
        plans: [{ id: 'P' }, { id: 'Q' }],
        tasks: [
          { ...task, id: a },
          { ...task, id: b, title: '画面', description: '日本語', dependsOn: [a] },
          { ...task, id: 'else', planId: 'Q', title: '別計画' },
        ],
      },
      { id: 'B', records: [], links: [], tasks: [{ ...task, id: 'other', title: '別案件' }] },
    ];
  });
  const calls = [];
  const request = async (url, options) => {
    calls.push({ url, options });
    return reply(answer);
  };
  const url = new URL('http://localhost/api/tasks/branch-proposals');
  const run = (body = input, services = {}, session = c) =>
    handle({ c, session, method: 'POST', url, body }, { request, ...services });
  return { c, update, calls, run, request, url };
}

test('認証付きHTTPで確認した全文だけを同時送信でも一度だけ送り、計画を変更しない', async (t) => {
  const { c, request, calls, url } = setup(t);
  const before = readProjects(c);
  let dash;
  t.mock.method(console, 'log', (s) => {
    dash = new URL(s.slice('Dashboard: '.length));
  });
  const srv = server(
    c,
    0,
    new Map([['tasks', (args) => handle({ ...args, session: srv }, { request })]]),
  );
  t.after(() => srv.close());
  await once(srv, 'listening');
  const post = (body, token = dash.hash.slice(1), origin = dash.origin) =>
    fetch(new URL(url.pathname, dash), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        Origin: origin,
      },
      body: JSON.stringify(body),
    });
  assert.equal((await post(input, 'invalid')).status, 403);
  assert.equal((await post(input, undefined, 'https://example.invalid')).status, 403);
  const preview = await (await post(input)).json();
  assert.equal(preview.ai, 'Claude');
  assert.match(JSON.stringify(preview), /日本語/);
  assert.doesNotMatch(JSON.stringify(preview), /非公開メモ|別案件|別計画|synthetic-branch-key/);
  assert.equal(calls.length, 0);
  const results = await Promise.all([post(send(preview)), post(send(preview))]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual(await results.find((r) => r.ok).json(), answer);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, preview.endpoint);
  assert.equal(calls[0].options.body, JSON.stringify(preview.payload));
  assert.equal(calls[0].options.redirect, 'error');
  assert.deepEqual(readProjects(c), before);
});

test('確認・対象・接続・案件往復・依存変更・期限を照合。不成立でも確認を消費', async (t) => {
  const { run, calls, update } = setup(t);
  for (const change of [
    { projectId: 'B' },
    { planId: 'Q' },
    { taskIds: [] },
    { taskIds: [a, a] },
    { taskIds: [b] },
    { taskIds: ['else'] },
    { taskIds: ['other'] },
    { payload: {} },
    { ai: 'other' },
  ])
    await assert.rejects(run({ ...input, ...change }));
  for (const change of [
    { approved: false },
    { approved: 1 },
    { confirmation: 'fake' },
    { taskIds: [b, a] },
    { ai: 'Codex' },
    { payload: {} },
  ]) {
    const body = send(await run());
    await assert.rejects(run({ ...body, ...change }));
    await assert.rejects(run(body));
  }
  const body = send(await run());
  await assert.rejects(run(body, {}, {}));
  const switchTo = (id) =>
    update((_, db) => {
      db.activeProjectId = id;
    });
  switchTo('B');
  switchTo('A');
  await assert.rejects(run(body));
  for (const change of [
    (p) => {
      p.tasks[0].title = '変更';
    },
    (p) => {
      p.tasks[1].dependsOn = [];
    },
    (p) => {
      p.githubRepositoryId = 42;
    },
    (p) => {
      p.githubLinkVersion = 'new';
    },
    (p) => {
      p.branchPlans = [{ planId: 'P', repositoryId: 42, rows: [] }];
    },
    (p) => {
      p.defaults.rules = ['R'];
    },
    () => {
      process.env.ANTHROPIC_API_KEY = 'synthetic-new-key';
    },
  ]) {
    const approved = send(await run());
    update(change);
    await assert.rejects(run(approved));
  }
  const expired = send(await run());
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 300000);
  await assert.rejects(run(expired));
  assert.equal(calls.length, 0);
});

test('秘密情報・バイト超過と応答待ちの変更を拒否し、通信失敗も再送しない', async (t) => {
  const { run, update, calls } = setup(t);
  for (const description of ['password=value', 'synthetic-branch-key', 'あ'.repeat(44000)]) {
    update((p) => {
      p.tasks[0].description = description;
    });
    await assert.rejects(run());
  }
  assert.equal(calls.length, 0);
  update((p) => {
    p.tasks[0].description = '安全';
  });
  for (const request of [
    async () => {
      update((p) => {
        p.tasks[0].title = '更新';
      });
      return reply(answer);
    },
    async () => {
      process.env.ANTHROPIC_API_KEY = 'synthetic-replaced';
      return reply(answer);
    },
    async () => {
      throw Error('private');
    },
  ]) {
    const body = send(await run());
    await assert.rejects(run(body, { request }), /確認/);
    await assert.rejects(run(body));
  }
  assert.equal(calls.length, 0);
});

test('既存依存の消失、循環、欠落、仮名や不明点の不正、重複キーを拒否', async (t) => {
  const { run } = setup(t);
  const [first, last] = answer.proposals;
  for (const change of [
    { dependsOn: [] },
    { dependsOn: [a, a] },
    { dependsOn: [a, b] },
    { conflictTaskIds: ['other'] },
    { taskId: a },
    { order: 1 },
    { order: 0 },
    { order: 3 },
    { order: '2' },
    { branchName: 'Feat/Base' },
    { branchName: 'feat' },
    { branchName: 'HEAD' },
    { branchName: '../bad' },
    { unknowns: [1] },
    { unknowns: ['不明', '不明'] },
    { unknowns: 'なし' },
    { reason: 'secret' },
    { extra: 1 },
  ]) {
    await assert.rejects(
      run(send(await run()), {
        request: async () => reply({ proposals: [first, { ...last, ...change }] }),
      }),
    );
  }
  for (const raw of [
    '{}',
    '{"proposals":[]}',
    JSON.stringify({ proposals: [{ ...first, dependsOn: [b] }, last] }),
    JSON.stringify(answer).replace('"order":1', '"order":3,"order":1'),
  ]) {
    await assert.rejects(
      run(send(await run()), {
        request: async () =>
          Response.json({
            type: 'message',
            role: 'assistant',
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: raw }],
          }),
      }),
    );
  }
});

test('模擬Codexは隔離と専用応答検証を通し、再ログイン・予約直前の変更で本文を送らない', async (t) => {
  const { run, update } = setup(t);
  const options = { answer };
  const { client, calls } = mockCodex(options);
  const login = async () => {
    await client.settings('login');
    await setImmediate();
    await client.settings();
  };
  await login();
  const base = { ...input, ai: 'Codex' };
  const invoke = (body = base) => run(body, { connection: client });
  const preview = await invoke();
  assert.deepEqual(await invoke(send(preview, base)), answer);
  const turns = () => calls.filter((c) => c.method === 'turn/start');
  assert.equal(turns()[0].params.input[0].text, preview.payload.text);
  assert.equal(calls.find((c) => c.method === 'thread/start').params.sandbox, 'read-only');
  options.answer = { proposals: [] };
  await assert.rejects(invoke(send(await invoke(), base)));
  const stale = send(await invoke(), base);
  await client.settings('logout');
  await login();
  await assert.rejects(invoke(stale));
  options.before = () =>
    update((p) => {
      p.tasks[0].title = '更新';
    });
  await assert.rejects(invoke(send(await invoke(), base)));
  assert.equal(turns().length, 2);
});

const draftModule = new URL('../../../app/server/draft-check.mjs', import.meta.url);
test(
  '下書きとブランチ提案の確認を相互に拒否し送信・計画変更なし',
  { skip: !existsSync(draftModule) },
  async (t) => {
    const { c, update, run, calls, request } = setup(t);
    const draft = await import(draftModule.href);
    update((p) => {
      p.defaults.draftCheck = true;
    });
    const before = readProjects(c);
    const url = new URL('http://localhost/api/draft-check');
    const call = (body) =>
      draft.handle({ c, url, method: body ? 'POST' : 'GET', body }, { request });
    const { version } = await call();
    const base = {
      action: 'preview',
      version,
      projectId: 'A',
      provider: 'Claude',
      draft: { kind: 'SPEC', title: '仕様', content: '合成' },
    };
    const first = await call(base);
    const next = await call({
      ...base,
      action: 'providerPreview',
      confirmation: first.confirmation,
    });
    for (const { confirmation } of [first, next]) {
      const preview = await run();
      await assert.rejects(run({ ...send(preview), confirmation }));
      await assert.rejects(
        call({ ...base, action: 'providerPreview', confirmation: preview.confirmation }),
      );
      await assert.rejects(
        call({ ...base, action: 'send', approved: true, confirmation: preview.confirmation }),
      );
    }
    assert.equal(calls.length, 0);
    assert.deepEqual(readProjects(c), before);
  },
);
