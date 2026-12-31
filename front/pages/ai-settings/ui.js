import { api } from '/static/api/client.js';
const { document, location } = globalThis;
const $ = (id) => document.getElementById(id);
const messages = {
  missing:
    '未導入です。Windows x64 版 codex-app-server 0.180.0 を %LOCALAPPDATA%\\Waterfall Dev Assistant\\bin に配置するか、絶対パスを ACH_CODEX_APP_SERVER に設定して再起動してください。',
  signedOut: '未ログイン',
  starting: '接続中…',
  waiting: 'ブラウザーでログインを完了し、この画面に戻ってください。',
  checking: 'ログインを確認中…',
  ready: 'ログイン済み',
  expired: '期限切れ、または接続が切れました。再ログインしてください。',
  failed:
    '接続に失敗しました。対応版と隔離設定を確認し、他のログインを終了して再試行してください。',
};
$('instructions').href = '/ai-rules.html' + location.hash;
let claudeVersion;
function displayClaude(data) {
  claudeVersion = data.claudeVersion;
  $('key-error').textContent = '';
  $('claude').textContent = data.claudeRejected
    ? '認証失敗 · キーを再設定してください'
    : data.claudeVerified
      ? '認証済み（前回送信時）'
      : data.claudeConfigured
        ? 'API キー設定済み'
        : 'API キー未設定';
  $('source').textContent =
    (data.claudeSource === 'memory'
      ? '今回の起動中のみ有効です。'
      : data.claudeSource === 'environment'
        ? '起動時の ANTHROPIC_API_KEY を使用します。'
        : '詳細を開いて設定します。') +
    (data.claudeConfigured && !data.claudeVerified ? ' 認証は初回送信時に確認します。' : '') +
    (data.claudeEnvironment && data.claudeSource !== 'environment'
      ? ' 再起動後は環境変数に戻ります。'
      : '');
  $('clearClaude').hidden = !data.claudeConfigured;
  $('useEnvironment').hidden = !data.claudeEnvironment || data.claudeSource === 'environment';
}
let timer,
  pending = false;
async function update(action) {
  if (pending) return;
  clearTimeout(timer);
  pending = true;
  const buttons = document.querySelectorAll('main button');
  for (const button of buttons) button.disabled = true;
  let tab;
  try {
    if (action === 'login') {
      tab = globalThis.open('about:blank', '_blank');
      if (!tab) {
        $('state').textContent = 'ポップアップを許可して再試行してください。';
        return;
      }
      tab.opener = null;
    }
    const summary = !action && new URLSearchParams(location.search).get('view') === 'claude';
    const data = await api(
      summary ? '/api/ai-settings?summary' : '/api/ai-settings',
      action
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action }),
          }
        : {},
    );
    const { state, authUrl, busy } = data;
    displayClaude(data);
    if (tab && authUrl) tab.location.replace(authUrl);
    else tab?.close();
    $('state').textContent = messages[state];
    $('login').hidden = !['signedOut', 'expired', 'failed'].includes(state);
    $('cancel').hidden = state !== 'waiting';
    $('logout').hidden = state !== 'ready';
    if (!summary && (busy || ['waiting', 'checking', 'starting'].includes(state)))
      timer = setTimeout(() => update(), 1500);
  } catch {
    tab?.close();
    $('state').textContent = $('claude').textContent =
      '接続を確認できません。起動時の URL から開き直してください。';
    claudeVersion = undefined;
  } finally {
    pending = false;
    for (const button of buttons) button.disabled = false;
    for (const id of ['setClaude', 'clearClaude', 'useEnvironment'])
      $(id).disabled = !claudeVersion;
  }
}
for (const action of ['login', 'cancel', 'logout']) $(action).onclick = () => update(action);
$('refresh').onclick = $('refreshClaude').onclick = () => update();
$('return').hidden = new URLSearchParams(location.search).get('from') !== 'chat';
$('back').onclick = () => globalThis.close();
const erase = () => {
  $('key').value = '';
};
globalThis.addEventListener('pagehide', erase);
new MutationObserver(() => {
  if (document.body.dataset.view !== 'claude') erase();
  if (document.body.dataset.view === 'codex') update();
}).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
$('credentials').ontoggle = () => {
  if (!$('credentials').open) erase();
};
for (const action of ['setClaude', 'clearClaude', 'useEnvironment']) {
  $(action).onclick = async () => {
    if (pending) return;
    const body = { action, version: claudeVersion };
    if (action === 'setClaude') body.key = $('key').value.trim();
    erase();
    pending = true;
    try {
      const data = await api('/api/ai-settings', {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      displayClaude(data);
      $('credentials').open = false;
    } catch {
      $('key-error').textContent = '変更できません。状態を更新し、キーと接続を確認してください。';
    } finally {
      pending = false;
    }
  };
}
update();
