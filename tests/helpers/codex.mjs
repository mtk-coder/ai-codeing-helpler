import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { join } from 'node:path';
import { createCodex, model } from '../../app/integrations/codex.mjs';
import { answer } from './ai-provider.mjs';

function configuration(home) {
  const user = {
    project_root_markers: ['.ach-root'],
    cli_auth_credentials_store: 'ephemeral',
    mcp_oauth_credentials_store: 'disabled',
    mcp_servers: {},
    model_provider: 'openai',
    web_search: 'disabled',
    analytics: { enabled: false },
    features: {
      skip_host_skill_discovery: true,
      apps: false,
      plugins: false,
      hooks: false,
      shell_tool: false,
      unified_exec: false,
      image_generation: false,
      view_image: false,
      memories: false,
      computer_use: false,
      browser_use: false,
      code_mode: false,
      shell_snapshot: false,
      host_skills_read: false,
    },
  };
  const flags = { forced_login_method: 'chatgpt' };
  return {
    config: {
      ...structuredClone(user),
      ...flags,
      chatgpt_base_url: 'https://chatgpt.com/backend-api/',
      openai_base_url: null,
    },
    layers: [
      { name: { type: 'sessionFlags' }, config: flags },
      { name: { type: 'user', file: join(home, 'config.toml'), profile: null }, config: user },
      { name: { type: 'system' }, config: {} },
    ],
  };
}

export function mockCodex(options = {}) {
  const calls = [];
  const home = process.cwd();
  let emit;
  const client = createCodex(
    () => {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.kill = () => child.stdout.end();
      let ready = false;
      const write = (data) => child.stdout.write(JSON.stringify(data) + '\n');
      emit = (method, params) => write({ method, params });
      child.stdin.on('data', (line) => {
        const { id, method, params } = JSON.parse(line);
        calls.push({ method, params });
        if (!id) return;
        const result = {
          initialize: { codexHome: home },
          'config/read': configuration(home),
          'mcpServerStatus/list': { data: options.mcp ? [{}] : [], nextCursor: null },
          'account/read': {
            account:
              ready && !options.expired
                ? { type: 'chatgpt', email: options.email ?? 'private@example.invalid' }
                : null,
          },
          'account/login/start': {
            type: 'chatgpt',
            loginId: 'private-login-id',
            authUrl:
              options.url ??
              'https://auth.openai.com/oauth/authorize?redirect_uri=http://127.0.0.1:1455/auth/callback&response_type=code&code_challenge_method=S256&state=demo&code_challenge=demo',
          },
          'account/login/cancel': { status: 'canceled' },
          'account/logout': {},
          'thread/start': {
            isolatedDynamicTools: !options.unsafe,
            thread: { id: 'thread', ephemeral: true },
            approvalPolicy: 'never',
            sandbox: { type: 'readOnly' },
            model,
            modelProvider: 'openai',
            cwd: home,
            instructionSources: [],
          },
          'turn/start': { turn: { id: 'turn' } },
        }[method];
        if (method === 'config/read') {
          if (options.inherited)
            result.layers.push({ name: { type: 'project' }, config: { hooks: {} } });
          options.changeConfig?.(result);
        }
        if (method === 'thread/start') options.before?.();
        write({ id, result });
        if (method === 'account/login/start' && !options.wait)
          setImmediate(() => {
            ready = true;
            emit('account/login/completed', { loginId: result.loginId, success: true });
          });
        if (method === 'turn/start')
          setImmediate(() => {
            if (options.disconnect) return child.emit('exit');
            if (options.tool) return write({ id: 99, method: 'item/tool/call', params: {} });
            emit('item/completed', {
              threadId: 'thread',
              turnId: 'turn',
              item: {
                type: 'agentMessage',
                text: options.raw ?? JSON.stringify(options.answer ?? answer),
              },
            });
            emit('turn/completed', {
              threadId: 'thread',
              turn: { id: 'turn', status: 'completed' },
            });
          });
      });
      return { home, child };
    },
    async () => {},
  );
  return { client, calls };
}
