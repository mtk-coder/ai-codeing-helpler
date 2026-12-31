import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const scope = new AsyncLocalStorage();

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
  const state = scope.getStore();
  if (state && state.source !== 'environment') return state.key;
  return process.env.ANTHROPIC_API_KEY?.trim();
}

export function claudeTicket() {
  return scope.getStore()?.version;
}

export function claudeSettings(change) {
  const state = scope.getStore();
  if (change) {
    if (!state || change.version !== state.version)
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
  return {
    claudeVersion: state?.version,
    claudeConfigured: Boolean(claudeKey()),
    claudeSource: claudeKey() ? (state?.source ?? 'environment') : 'none',
    claudeEnvironment: Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
    claudeVerified: !!state?.verified,
    claudeRejected: !!state?.rejected,
  };
}

export function sessionCodex(create) {
  const state = scope.getStore();
  if (state) return (state.codex ??= create());
}

export function recordClaudeResponse(version, key, response) {
  const state = scope.getStore();
  if (!state || state.version !== version || key !== claudeKey()) return;
  if (response.ok) state.verified = true;
  if (response.status === 401) {
    disconnect(state);
    state.rejected = true;
  }
}
