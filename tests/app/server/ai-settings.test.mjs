import test from 'node:test';
import { once } from 'node:events';
import { server } from '../../../app/server/web.mjs';
import { reply } from '../../helpers/ai-provider.mjs';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { handle } from '../../../app/server/ai-settings.mjs';
import { handle as rules } from '../../../app/server/ai-rules.mjs';
import { mockCodex } from '../../helpers/codex.mjs';
import { fixture } from '../../helpers/ai-provider.mjs';
import { assertAiResultCurrent, getAiResult } from '../../../app/core/ai-results.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';

test('認証情報は公開せず、操作以外の入力を拒否', async () => {
  const { client } = mockCodex();
  const api = (body) =>
    handle(
      { url: new URL('http://localhost/api/ai-settings'), method: body ? 'POST' : 'GET', body },
      client,
    );
  await assert.rejects(api({ action: 'login', key: 'bad' }));
  await api({ action: 'login' });
  await setImmediate();
  const result = await api();
  assert.equal(result.state, 'ready');
  assert.doesNotMatch(JSON.stringify(result), /private|authUrl|auth.openai/);
});
for (const [expected, options] of [
  ['success', {}],
  ['unknown', { disconnect: true }],
  ['invalid', { answer: { patch: 'token=private', blocks: [] } }],
  ['stale', {}],
]) {
  test('選択ファイル限定・重複防止 ' + expected, async (t) => {
    const { c, input } = fixture(t);
    const { client, calls } = mockCodex(options);
    input.ai = 'Codex';
    const api = (body) =>
      rules(
        {
          c,
          url: new URL('http://localhost/api/ai-rules/instructions'),
          method: 'POST',
          body: { ...input, ...body },
        },
        undefined,
        undefined,
        undefined,
        client,
      );
    const { previewId } = api({ action: 'preview' });
    const preview = { previewId, action: 'providerPreview', targetPaths: ['note.txt'] };
    assert.throws(() => api(preview));
    await client.settings('login');
    await setImmediate();
    await client.settings();
    const { confirmation, payload } = api(preview);
    const send = { ...preview, action: 'send', confirmation, approved: true };
    assert.throws(() => api({ ...send, approved: false }));
    if (expected === 'stale') {
      options.before = () =>
        updateProjects(c, (db) => {
          db.projects[0].aiRules.rules[0].text = '別の指示';
        });
      await assert.rejects(api(send));
      assert.ok(!calls.some((c) => c.method === 'turn/start'));
      return;
    }
    const result = await api(send);
    assert.equal(result.status, expected);
    assert.throws(() => api(send));
    const requests = calls.filter((c) => c.method === 'turn/start');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].params.input[0].text, payload.text);
    assert.doesNotMatch(JSON.stringify(calls), /blocked|excluded|local.txt|config.txt|password/);
    const start = calls.find((c) => c.method === 'thread/start').params;
    assert.deepEqual(start.environments, []);
    assert.deepEqual(start.dynamicTools, []);
    assert.equal(start.isolatedDynamicTools, true);
    const project = readProjects(c).projects[0];
    assert.doesNotMatch(JSON.stringify(project.aiResults), /private|authUrl/);
    if (expected === 'success') {
      assertAiResultCurrent(project, result.resultId);
      assert.equal(getAiResult(project, result.resultId).ai, 'Codex');
    } else assert.equal(getAiResult(project, result.resultId), undefined);
  });
}

test('実 HTTP で Origin・再起動・キー交換時の送信確認の無効化と認証状態を検証', async (t) => {
  const { c, input } = fixture(t);
  const previous = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  t.after(() => {
    if (previous !== undefined) process.env.ANTHROPIC_API_KEY = previous;
  });
  let url;
  const key = 'synthetic-credential-only';
  const logs = [];
  t.mock.method(console, 'log', (line) => {
    logs.push(line);
    if (line.startsWith('Dashboard: ')) url = new URL(line.slice(11));
  });
  let calls = 0;
  const routes = new Map([
    ['ai-settings', handle],
    [
      'ai-rules',
      (args) =>
        rules(args, undefined, undefined, async (_, init) => {
          calls++;
          assert.ok(init.headers.Authorization === 'Bearer ' + key);
          return reply();
        }),
    ],
  ]);
  const start = async () => {
    const srv = server(c, 0, routes);
    t.after(() => srv.close());
    await once(srv, 'listening');
    return srv;
  };
  const srv = await start();
  const settings = '/api/ai-settings';
  const request = async (body, path = settings, origin = url.origin, status = 200) => {
    const response = await fetch(url.origin + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + url.hash.slice(1),
        Origin: origin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const data = await response.text();
    assert.ok(!data.includes(key));
    assert.equal(response.status, status);
    return JSON.parse(data);
  };
  const set = async () => ({ action: 'setClaude', version: (await request()).claudeVersion, key });
  const change = await set();
  await request(change, settings, 'https://example.invalid', 403);
  await request({ ...change, extra: key }, settings, undefined, 409);
  assert.equal((await request(change)).claudeVerified, false);
  await request(change, settings, undefined, 409);
  const send = (fields, status) =>
    request({ ...input, ...fields }, '/api/ai-rules/instructions', undefined, status);
  const { previewId } = await send({ action: 'preview' });
  const draft = { action: 'providerPreview', previewId, targetPaths: ['note.txt'] };
  const deliver = (confirmation, status) =>
    send({ ...draft, action: 'send', confirmation, approved: true }, status);
  const first = await send(draft);
  await request(await set());
  await deliver(first.confirmation, 409);
  assert.equal(calls, 0);
  assert.equal((await deliver((await send(draft)).confirmation)).status, 'success');
  assert.equal(calls, 1);
  assert.equal((await request()).claudeVerified, true);
  assert.ok(!JSON.stringify([readProjects(c), logs]).includes(key));
  await new Promise((resolve) => srv.close(resolve));
  await start();
  assert.equal((await request()).claudeConfigured, false);
});
