import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { mkdirSync, realpathSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareLaunch, launchOptions, findAppServer } from '../../../app/integrations/codex.mjs';
import { mockCodex } from '../../helpers/codex.mjs';

test('専用 config.toml にホストスキル無効を明記し、既存設定は上書きしない', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ach-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'config.toml');
  writeFileSync(file, 'existing');
  assert.throws(() => prepareLaunch(dir));
  assert.equal(readFileSync(file, 'utf8'), 'existing');
  const home = mkdtempSync(join(dir, 'fresh-'));
  assert.deepEqual(prepareLaunch(home), ['--forced-login-method', 'chatgpt']);
  const text = readFileSync(join(home, 'config.toml'), 'utf8');
  assert.match(text, /^\[features\]\n(?:\w+ = (?:true|false)\n)*host_skills_read = false\n$/m);
  assert.match(text, /^cli_auth_credentials_store = "ephemeral"$/m);
  assert.match(text, /^mcp_servers = \{\}$/m);
});

test('設定の出所・固定値・実効値と公式の既定接続先をログイン前と送信前に照合する', async () => {
  for (const changeConfig of [
    ({ layers }) => {
      layers[1].name.file = join(process.cwd(), 'other.toml');
    },
    ({ layers }) => {
      layers[1].name.profile = 'other';
    },
    ({ layers }) => {
      layers[1].disabledReason = 'disabled';
    },
    ({ layers }) => {
      layers[1].config.features.host_skills_read = true;
    },
    ({ layers }) => {
      layers[1].config.hooks = {};
    },
    ({ layers }) => {
      layers[0].config.model_provider = 'other';
    },
    ({ layers }) => {
      layers.push(layers[1]);
    },
    ({ layers }) => {
      layers.splice(1, 1);
    },
    ({ layers }) => {
      layers[2].config.mcp_servers = {};
    },
    ({ config }) => {
      config.project_root_markers = ['.git'];
    },
    ({ config }) => {
      config.features.host_skills_read = true;
    },
    ({ config }) => {
      delete config.features.host_skills_read;
    },
    ({ config }) => {
      config.features.skip_host_skill_discovery = false;
    },
    ({ config }) => {
      config.chatgpt_base_url = 'https://chatgpt.com/backend-api/other';
    },
    ({ config }) => {
      config.chatgpt_base_url = 'https://chatgpt.com.example.invalid/backend-api/';
    },
    ({ config }) => {
      config.chatgpt_base_url = null;
    },
    ({ config }) => {
      config.openai_base_url = 'https://example.invalid/';
    },
    ({ config }) => {
      delete config.openai_base_url;
    },
    ({ config }) => {
      delete config.mcp_servers;
    },
  ]) {
    const blocked = mockCodex({ changeConfig });
    assert.equal((await blocked.client.settings('login')).state, 'failed');
    assert.ok(!blocked.calls.some((c) => c.method === 'account/login/start'));
    const options = {};
    const { client, calls } = mockCodex(options);
    await client.settings('login');
    await setImmediate();
    assert.equal((await client.settings()).state, 'ready');
    options.changeConfig = changeConfig;
    await assert.rejects(client.send(() => assert.fail()));
    assert.ok(!calls.some((c) => ['thread/start', 'turn/start'].includes(c.method)));
  }
});

test('専用環境とブラウザー認証の取消・失効・ログアウト', async () => {
  const options = launchOptions('private');
  assert.deepEqual(Object.keys(options.env), [
    'SystemRoot',
    'HOME',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'TEMP',
    'TMP',
    'CODEX_HOME',
    'RUST_LOG',
  ]);
  assert.equal(options.stdio[2], 'ignore');
  const flags = { wait: true };
  const { client, calls } = mockCodex(flags);
  assert.equal((await client.settings('login')).state, 'waiting');
  assert.equal((await client.settings('cancel')).state, 'signedOut');
  assert.equal(calls.at(-1).method, 'account/login/cancel');
  flags.wait = false;
  for (const action of ['logout', undefined]) {
    await client.settings('login');
    await setImmediate();
    assert.equal((await client.settings()).state, 'ready');
    flags.expired = !action;
    assert.equal((await client.settings(action)).state, action ? 'signedOut' : 'expired');
    assert.throws(client.ticket);
  }
});
test('不正なURL、MCP、隔離失敗では本文を送らない', async () => {
  for (const flags of [
    { url: 'https://example.invalid/' },
    { inherited: true },
    { mcp: true },
    { unsafe: true },
  ]) {
    const { client, calls } = mockCodex(flags);
    const result = await client.settings('login');
    if (flags.unsafe) {
      await setImmediate();
      await client.settings();
      await assert.rejects(client.send(() => assert.fail()));
    } else assert.deepEqual(result, {
        state: 'failed',
        codexVersion: undefined,
        authUrl: undefined,
      });
    assert.ok(!calls.some((c) => c.method === 'turn/start'));
  }
});

test('サーバーからツール要求が届いたら応答・再送せず停止', async () => {
  const { client, calls } = mockCodex({ tool: true });
  await client.settings('login');
  await setImmediate();
  await client.settings();
  const result = await client.send(() => ({ row: {}, payload: { text: '合成データ' } }));
  assert.equal(result.result.status, 'unknown');
  assert.equal(calls.at(-1).method, 'turn/start');
  assert.throws(client.ticket);
});

test('合成ホームの固定配置だけを検出し、不正な明示指定を迂回しない', (t) => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'wda-path-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { LOCALAPPDATA: root, PATH: root };
  const explicit = join(root, 'codex-app-server.exe');
  writeFileSync(explicit, 'synthetic');
  assert.equal(findAppServer(env), undefined);
  const bin = join(root, 'Waterfall Dev Assistant', 'bin');
  mkdirSync(bin, { recursive: true });
  const candidate = join(bin, 'codex-app-server-x86_64-pc-windows-msvc.exe');
  writeFileSync(candidate, 'synthetic');
  assert.equal(findAppServer(env), candidate);
  for (const path of ['relative.exe', bin, join(root, 'missing.exe')])
    assert.equal(findAppServer({ ...env, ACH_CODEX_APP_SERVER: path }), undefined);
  assert.equal(findAppServer({ ...env, ACH_CODEX_APP_SERVER: explicit }), explicit);
});

test('接続の版はログインごとの乱数で、状態の取得と送信では変わらない', async () => {
  const options = {};
  const { client } = mockCodex(options);
  const login = async () => {
    await client.settings('login');
    await setImmediate();
    return (await client.settings()).codexVersion;
  };
  assert.equal((await client.settings()).codexVersion, undefined);
  const first = await login();
  assert.match(first, /^[0-9a-f-]{36}$/);
  // 同時の取得は、片方が混雑として返る。
  for (const result of await Promise.all([client.settings(), client.settings()]))
    assert.equal(result.codexVersion, first);
  await client.send(() => ({ payload: { text: '質問' } }), true);
  assert.equal((await client.settings()).codexVersion, first);
  // 送信の照合に使う値は渡さない。
  assert.notEqual(first, client.ticket());

  assert.equal((await client.settings('logout')).codexVersion, undefined);
  const second = await login();
  options.email = 'other@example.invalid';
  await client.settings('logout');
  const third = await login();
  assert.equal(new Set([first, second, third]).size, 3);
  for (const value of [second, third]) assert.match(value, /^[0-9a-f-]{36}$/);
});
