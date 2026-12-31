import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const scope = new AsyncLocalStorage();
const direct = { source: 'environment', version: randomUUID() };

// HTTP 外の直接呼び出しも含め、環境変数の変更を観測したら確認を失効させる。
// 送信確認にはキー自体やそのハッシュを含めず、独立した乱数だけを使う。
function current() {
  const state = scope.getStore() ?? direct;
  if (state.source === 'environment') {
    const key = process.env.ANTHROPIC_API_KEY?.trim();
    if (state.key !== key) {
      state.key = key;
      state.version = randomUUID();
      state.verified = false;
    }
  }
  return state;
}

// 起動 URL ごとに分離する。案件データ・子プロセス環境・通常の CLI には渡さない。
export function aiSession(server) {
  const state = { version: randomUUID(), source: 'environment', verified: false };
  server.once('close', () => {
    disconnect(state);
    state.codex?.close();
  });
  return (run) => scope.run(state, run);
}

function disconnect(state) {
  state.version = randomUUID();
  state.source = 'none';
  state.key = undefined;
  state.verified = false;
  state.rejected = false;
}

export function claudeKey() {
  return current().key;
}

export function claudeTicket() {
  return current().version;
}

export function claudeSettings(change) {
  const state = current();
  if (change) {
    if (state === direct || change.version !== state.version)
      throw new Error('接続状態が変わりました。更新してからやり直してください。');
    const set = change.action === 'setClaude';
    if (
      Object.keys(change).length !== (set ? 3 : 2) ||
      (set && (typeof change.key !== 'string' || !/^[!-~]{16,1024}$/.test(change.key)))
    )
      throw new Error('API キーを確認してください。');
    disconnect(state);
    if (set) {
      state.source = 'memory';
      state.key = change.key;
    } else if (change.action === 'useEnvironment') state.source = 'environment';
  }
  const configured = Boolean(claudeKey());
  return {
    claudeVersion: state.version,
    claudeConfigured: configured,
    claudeSource: configured ? state.source : 'none',
    claudeEnvironment: Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
    claudeVerified: !!state.verified,
    claudeRejected: !!state.rejected,
  };
}

export function sessionCodex(create) {
  const state = scope.getStore();
  if (state) return (state.codex ??= create());
}

export function recordClaudeResponse(version, key, response) {
  const state = current();
  if (state === direct || state.version !== version || key !== state.key) return;
  if (response.ok) state.verified = true;
  if (response.status === 401) {
    disconnect(state);
    state.rejected = true;
  }
}
