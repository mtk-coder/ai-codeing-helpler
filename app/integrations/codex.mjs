import { sessionCodex } from './ai-session.mjs';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { isAbsolute, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { validateAnswer } from './claude.mjs';

export const endpoint = 'OpenAI Codex · ChatGPT';
export const model = 'gpt-6.2-sol';
const hash = '18a9ac0a102050885511ed79ddf52617c18343a04a10887230f542ab410a4ccc';
// 初期設定の明示指定が壊れていても別の実行ファイルに切り替えない。
export function findAppServer(env = process.env) {
  const official = 'codex-app-server-x86_64-pc-windows-msvc.exe';
  const roots = [env.LOCALAPPDATA, env.ProgramFiles].filter(Boolean);
  const candidates = env.ACH_CODEX_APP_SERVER
    ? [env.ACH_CODEX_APP_SERVER]
    : roots.flatMap((root) => [official, 'codex-app-server.exe'].map((name) =>
        join(root, 'Waterfall Dev Assistant', 'bin', name)));
  return candidates.find((file) => {
    if (!isAbsolute(file) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(file))) return false;
    try {
      const info = lstatSync(file);
      return info.isFile() && info.size > 0 && info.size <= 512 * 1024 * 1024 &&
        realpathSync.native(file) === resolve(file);
    } catch {
      return false;
    }
  });
}
const unavailable = 'Codex の接続を確認できません。AI接続設定から再ログインしてください。';
const disabled = [
  'apps',
  'plugins',
  'hooks',
  'shell_tool',
  'unified_exec',
  'image_generation',
  'view_image',
  'memories',
  'computer_use',
  'browser_use',
  'code_mode',
  'shell_snapshot',
  'host_skills_read',
];

// 0.180.0 は features.host_skills_read を -c から受け付けない。
// 専用ホームの固定設定と、config/read が返す層を同じ定義から照合する。
const fixedConfig = {
  project_root_markers: ['.ach-root'],
  cli_auth_credentials_store: 'ephemeral',
  mcp_oauth_credentials_store: 'disabled',
  mcp_servers: {},
  model_provider: 'openai',
  web_search: 'disabled',
  analytics: { enabled: false },
  features: {
    skip_host_skill_discovery: true,
    ...Object.fromEntries(disabled.map((key) => [key, false])),
  },
};

export function prepareLaunch(home) {
  mkdirSync(join(home, '.ach-root'));
  const { features, analytics, ...root } = fixedConfig;
  // 固定値は文字列、文字列配列、真偽値、空の表に限定する。
  const lines = (values) =>
    Object.entries(values).map(([key, value]) => key + ' = ' + JSON.stringify(value));
  const text = [
    ...lines(root),
    '[analytics]',
    ...lines(analytics),
    '[features]',
    ...lines(features),
    '',
  ].join('\n');
  writeFileSync(join(home, 'config.toml'), text, { flag: 'wx', mode: 0o600 });
  return ['--forced-login-method', 'chatgpt'];
}
export function launchOptions(home) {
  return {
    cwd: home,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: {
      SystemRoot: process.env.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: home,
      APPDATA: home,
      TEMP: home,
      TMP: home,
      CODEX_HOME: home,
      RUST_LOG: 'off',
    },
  };
}
function installed() {
  return process.platform === 'win32' && process.arch === 'x64' && findAppServer();
}
function guard(ok) {
  if (!ok) throw new Error(unavailable);
}
function launch() {
  const binary = installed();
  guard(binary);
  // システム設定の上書きや読み込みを避け、管理対象端末は対象外とする。
  for (const dir of new Set([process.env.ProgramData, 'C:\\ProgramData'])) {
    guard(dir && isAbsolute(dir));
    try {
      lstatSync(join(dir, 'OpenAI', 'Codex'));
      throw new Error();
    } catch (e) {
      guard(e.code === 'ENOENT');
    }
  }
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'ach-'));
  const clean = () => rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  try {
    const exe = join(home, 'codex-app-server.exe');
    copyFileSync(binary, exe);
    guard(createHash('sha256').update(readFileSync(exe)).digest('hex') === hash);
    const child = spawn(exe, prepareLaunch(home), launchOptions(home));
    child.once('close', () => {
      try {
        clean();
      } catch {
        /* OS が使用中の一時ファイル */
      }
    });
    return { child, home };
  } catch (e) {
    clean();
    throw e;
  }
}

// 他のログイン処理が使っているポートを公式クライアントが取り消さないようにする。
function freePort() {
  return new Promise((done, fail) => {
    const server = createServer((socket) => socket.destroy());
    server.once('error', fail);
    server.listen(1455, '127.0.0.1', () => server.close(done));
  });
}

// stdio は一度に 1 要求だけを扱う。予期しないサーバー要求は承認せず終了。
export function transport({ child, home }, notify, onClose) {
  let id = 0,
    pending,
    closed = false,
    buffer = '';
  function close() {
    if (closed) return;
    closed = true;
    child.kill();
    pending?.fail();
    onClose();
  }
  for (const stream of [child, child.stdin, child.stdout]) stream.on('error', close);
  child.once('exit', close);
  // 1 チャンクに応答と完了通知が連続して届いても、応答側の await を先に再開する。
  function drain() {
    try {
      guard(buffer.length < 2 * 1024 * 1024);
      let end;
      while (!closed && (end = buffer.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if ('id' in msg) {
          guard(pending && msg.id === id && !msg.method && !msg.error && msg.result);
          pending.done(msg.result);
          pending = null;
          queueMicrotask(drain);
          return;
        } else notify(msg.method, msg.params);
      }
    } catch {
      close();
    }
  }
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    buffer += chunk;
    drain();
  });
  function write(msg) {
    guard(!closed);
    child.stdin.write(JSON.stringify(msg) + '\n');
  }
  function call(method, params = {}) {
    guard(!pending && !closed);
    return new Promise((done, fail) => {
      const timer = setTimeout(close, 20000);
      pending = {
        done(value) {
          clearTimeout(timer);
          done(value);
        },
        fail() {
          clearTimeout(timer);
          fail(new Error(unavailable));
        },
      };
      write({ id: ++id, method, params });
    });
  }
  return {
    home,
    call,
    close,
    async init() {
      const result = await call('initialize', {
        clientInfo: { name: 'ach', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      });
      guard(resolve(result.codexHome) === resolve(home));
      write({ method: 'initialized', params: {} });
    },
  };
}

async function isolation(rpc) {
  const { config, layers } = await rpc.call('config/read', { includeLayers: true, cwd: rpc.home });
  // 公式単体版が返す空の system 層以外、独自の設定層は受け付けない。
  const user = layers.find((l) => l.name.type === 'user');
  const flags = layers.find((l) => l.name.type === 'sessionFlags');
  const system = layers.find((l) => l.name.type === 'system');
  guard(
    layers.length === 3 &&
      layers.every((layer) => layer.disabledReason == null) &&
      user?.name.profile === null &&
      user.name.file === join(rpc.home, 'config.toml') &&
      isDeepStrictEqual(user.config, fixedConfig) &&
      isDeepStrictEqual(flags?.config, { forced_login_method: 'chatgpt' }) &&
      isDeepStrictEqual(system?.config, {}),
  );
  guard(
    config.cli_auth_credentials_store === 'ephemeral' &&
      config.mcp_oauth_credentials_store === 'disabled' &&
      config.model_provider === 'openai' &&
      config.web_search === 'disabled' &&
      config.chatgpt_base_url === 'https://chatgpt.com/backend-api/' &&
      config.openai_base_url === null &&
      config.forced_login_method === 'chatgpt' &&
      config.analytics?.enabled === false &&
      isDeepStrictEqual(config.project_root_markers, fixedConfig.project_root_markers) &&
      config.features.skip_host_skill_discovery === true &&
      disabled.every((k) => config.features[k] === false) &&
      isDeepStrictEqual(config.mcp_servers, {}),
  );
  const list = await rpc.call('mcpServerStatus/list');
  guard(isDeepStrictEqual(list.data, []) && list.nextCursor === null);
}

// ブラウザー認証開始に必要な項目だけを許可し、コールバックやトークンは受け付けない。
function browserUrl(value) {
  const url = new URL(value);
  const params = url.searchParams;
  const allowed = new Set([
    'response_type',
    'client_id',
    'redirect_uri',
    'code_challenge',
    'code_challenge_method',
    'state',
    'scope',
    'id_token_add_organizations',
    'codex_cli_simplified_flow',
    'originator',
  ]);
  guard(
    url.origin === 'https://auth.openai.com' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.pathname === '/oauth/authorize' &&
      [...params.keys()].every((k) => allowed.delete(k)) &&
      params.get('response_type') === 'code' &&
      params.get('code_challenge_method') === 'S256' &&
      params.get('state') &&
      params.get('code_challenge') &&
      params.get('redirect_uri') === 'http://127.0.0.1:1455/auth/callback',
  );
  return url.href;
}

export function createCodex(start = launch, checkPort = freePort) {
  let rpc,
    state = start === launch && !installed() ? 'missing' : 'signedOut',
    loginId,
    session,
    // ログインごとの乱数。送信の照合に使う session とは別の値にし、画面へ渡す。
    version,
    busy = false,
    timer,
    turn;
  function reset(next) {
    clearTimeout(timer);
    const old = rpc;
    rpc = loginId = session = version = undefined;
    state = next;
    old?.close();
    turn?.finish({ status: 'unknown' });
  }
  function notify(method, p) {
    if (method === 'account/login/completed' && state === 'waiting' && loginId === p.loginId) {
      clearTimeout(timer);
      if (p.success === true) state = 'checking';
      else reset('failed');
    }
    if (method === 'account/updated' && state === 'ready' && p.authMode !== 'chatgpt')
      reset('expired');
    if (method === 'configWarning' || method === 'model/rerouted') reset('failed');
    if (turn && p?.threadId === turn.threadId) {
      if (method === 'item/started' || method === 'item/completed') {
        guard(['userMessage', 'agentMessage', 'reasoning'].includes(p.item.type));
        if (
          method === 'item/completed' &&
          p.item.type === 'agentMessage' &&
          p.item.phase !== 'commentary'
        ) {
          guard(!turn.text);
          turn.text = p.item.text;
          turn.id = p.turnId;
        }
      }
      if (method === 'turn/completed') {
        guard(turn.expected && p.turn.id === turn.expected && p.turn.status === 'completed');
        if (!turn.id) {
          turn.finish({ status: 'invalid', failure: 'empty' });
          return;
        }
        guard(turn.id === turn.expected);
        try {
          turn.finish({ status: 'success', text: turn.validate(turn.text) });
        } catch {
          turn.finish({ status: 'invalid' });
        }
      }
    }
  }
  async function account() {
    const { account } = await rpc.call('account/read', { refreshToken: true });
    guard(rpc && account?.type === 'chatgpt');
    state = 'ready';
  }
  async function settings(action) {
    if (busy) return { state, codexVersion: version, busy: true };
    busy = true;
    let authUrl;
    try {
      if (action === 'login' && !rpc && state !== 'missing') {
        state = 'starting';
        const connection = transport(start(), notify, () => {
          if (rpc === connection) reset(state === 'ready' ? 'expired' : 'failed');
        });
        rpc = connection;
        await rpc.init();
        await isolation(rpc);
        guard((await rpc.call('account/read', { refreshToken: false })).account === null);
        await checkPort();
        const result = await rpc.call('account/login/start', {
          type: 'chatgpt',
          useHostedLoginSuccessPage: true,
        });
        guard(rpc && result.type === 'chatgpt' && result.loginId);
        authUrl = browserUrl(result.authUrl);
        loginId = result.loginId;
        session = randomUUID();
        version = randomUUID();
        state = 'waiting';
        timer = setTimeout(() => reset('expired'), 300000);
        timer.unref();
      } else if (action === 'cancel' && state === 'waiting') {
        await rpc.call('account/login/cancel', { loginId });
        reset('signedOut');
      } else if (action === 'logout' && state === 'ready') {
        await rpc.call('account/logout');
        reset('signedOut');
      } else if (!action && ['checking', 'ready'].includes(state)) await account();
    } catch {
      reset(state === 'ready' || state === 'checking' ? 'expired' : 'failed');
    } finally {
      busy = false;
    }
    return { state, codexVersion: version, authUrl };
  }
  function ticket() {
    guard(state === 'ready' && session);
    return session;
  }
  async function send(reserve, consultation = false) {
    ticket();
    guard(!busy);
    busy = true;
    let reserved;
    try {
      let response;
      try {
        await isolation(rpc);
        await account();
        response = await rpc.call('thread/start', {
          model,
          modelProvider: 'openai',
          cwd: rpc.home,
          ephemeral: true,
          sandbox: 'read-only',
          approvalPolicy: 'never',
          isolatedDynamicTools: true,
          environments: [],
          dynamicTools: [],
          baseInstructions: base,
          developerInstructions: consultation ? plain : developer,
        });
        guard(
          response.isolatedDynamicTools === true &&
            response.thread.ephemeral === true &&
            response.thread.id &&
            response.model === model &&
            response.modelProvider === 'openai' &&
            response.approvalPolicy === 'never' &&
            response.sandbox.type === 'readOnly' &&
            response.instructionSources.length === 0 &&
            resolve(response.cwd) === resolve(rpc.home),
        );
        await account();
      } catch {
        reset('expired');
        throw new Error(unavailable);
      }
      // ロック内で版を再検査し、予約後は await を挟まず書き込む。
      reserved = reserve();
      const threadId = response.thread.id;
      const result = await new Promise((resolveResult) => {
        const timeout = setTimeout(() => reset('failed'), 120000);
        turn = {
          threadId,
          validate: reserved.validate ?? validateAnswer,
          finish(value) {
            clearTimeout(timeout);
            turn = null;
            resolveResult(value);
          },
        };
        rpc
          .call('turn/start', {
            threadId,
            input: [{ type: 'text', text: reserved.payload.text, text_elements: [] }],
          })
          .then(({ turn: started }) => {
            if (turn && started.id) {
              turn.expected = started.id;
              if (consultation) reserved.accepted?.();
            }
          })
          .catch(() => reset('failed'));
      });
      return { row: reserved.row, result };
    } finally {
      busy = false;
    }
  }
  return {
    settings,
    snapshot: () => ({ state }),
    close: () => reset('expired'),
    ticket,
    send,
    get version() {
      return version;
    },
    get ready() {
      return state === 'ready';
    },
  };
}
const base = 'Use only the supplied text. Never call tools.';
const developer = 'Return one JSON object only.';
const plain = 'Answer the question in plain text. Do not make changes.';
export function codexMessage({ system, messages }, consultation = false) {
  return {
    model,
    baseInstructions: base,
    developerInstructions: consultation ? plain : developer,
    text: system + '\n\n' + messages[0].content,
  };
}
const clients = new WeakMap();
export function codex(c) {
  const local = sessionCodex(createCodex);
  if (local) return local;
  if (!clients.has(c)) clients.set(c, createCodex());
  return clients.get(c);
}
