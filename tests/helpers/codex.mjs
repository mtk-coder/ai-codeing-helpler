import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createCodex, model, disabled } from '../../app/integrations/codex.mjs';
import { answer } from './ai-provider.mjs';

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
          'config/read': {
            config: {
              cli_auth_credentials_store: 'ephemeral',
              mcp_oauth_credentials_store: 'disabled',
              web_search: 'disabled',
              model_provider: 'openai',
            },
            layers: options.inherited ? [{ name: { type: 'project' }, config: { hooks: {} } }] : [],
          },
          'mcpServerStatus/list': { data: options.mcp ? [{}] : [] },
          'account/read': {
            account:
              ready && !options.expired
                ? { type: 'chatgpt', email: 'private@example.invalid' }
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
        if (method === 'config/read')
          result.config.features = Object.fromEntries(disabled.map((k) => [k, false]));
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
              item: { type: 'agentMessage', text: JSON.stringify(options.answer ?? answer) },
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
