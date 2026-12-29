import test from 'node:test';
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
