import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  aiSession,
  claudeKey,
  claudeSettings,
  claudeTicket,
} from '../../../app/integrations/ai-session.mjs';
import { callClaude } from '../../../app/integrations/claude.mjs';
import { reply } from '../../helpers/ai-provider.mjs';

test('起動単位のキー、環境変数の復帰、解除後の遅延応答、失効を分離', async (t) => {
  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-environment';
  t.after(() => {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  });
  const server = new EventEmitter();
  const run = aiSession(server);
  const other = aiSession(new EventEmitter());
  await run(async () => {
    const key = 'synthetic-only-value';
    const set = () => claudeSettings({ action: 'setClaude', version: claudeTicket(), key });
    const initial = claudeTicket();
    assert.equal(claudeTicket(), initial);
    assert.notEqual(other(claudeTicket), initial);
    await callClaude({}, claudeKey(), async () => reply());
    assert.equal(claudeSettings().claudeVerified, true);
    process.env.ANTHROPIC_API_KEY = 'synthetic-rotated';
    const rotated = claudeSettings();
    assert.notEqual(rotated.claudeVersion, initial);
    assert.equal(rotated.claudeVerified, false);
    assert.equal(rotated.claudeVersion, claudeTicket());
    process.env.ANTHROPIC_API_KEY = 'synthetic-environment';
    const previous = claudeTicket();
    assert.notEqual(previous, initial);
    assert.equal(set().claudeVerified, false);
    assert.throws(() => claudeSettings({ action: 'clearClaude', version: previous }));
    assert.equal(claudeKey(), key);
    assert.equal(other(claudeKey), 'synthetic-environment');
    const held = Promise.withResolvers();
    const pending = callClaude({}, key, () => held.promise);
    set();
    held.resolve(reply());
    assert.equal((await pending).status, 'invalid');
    assert.equal(claudeSettings().claudeVerified, false);
    await callClaude({}, key, async () => reply());
    assert.equal(claudeSettings().claudeVerified, true);
    const echo = await callClaude(
      {},
      key,
      async () => reply({ answer: key }),
      (text) => text,
    );
    assert.equal(echo.status, 'invalid');
    await callClaude({}, key, async () => new Response(key, { status: 401 }));
    assert.equal(claudeSettings().claudeRejected, true);
    assert.equal(claudeKey(), undefined);
    claudeSettings({ action: 'useEnvironment', version: claudeTicket() });
    assert.equal(claudeKey(), 'synthetic-environment');
    set();
    server.emit('close');
    assert.equal(claudeKey(), undefined);
    assert.equal(other(claudeKey), 'synthetic-environment');
  });
});
