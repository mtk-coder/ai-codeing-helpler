import { api } from '/static/api/client.js';
const { document, location } = globalThis;
const $ = (id) => document.getElementById(id);
const messages = {
  missing:
    '未導入です。Windows x64 版 codex-app-server 0.180.0 の絶対パスを ACH_CODEX_APP_SERVER に設定して再起動してください。',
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
    const { state, authUrl, claudeConfigured, busy } = await api(
      '/api/ai-settings',
      action
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action }),
          }
        : {},
    );
    if (tab && authUrl) tab.location.replace(authUrl);
    else tab?.close();
    $('state').textContent = messages[state];
    $('claude').textContent = claudeConfigured ? 'API キー設定済み' : 'API キー未設定';
    $('login').hidden = !['signedOut', 'expired', 'failed'].includes(state);
    $('cancel').hidden = state !== 'waiting';
    $('logout').hidden = state !== 'ready';
    if (busy || ['waiting', 'checking', 'starting'].includes(state))
      timer = setTimeout(() => update(), 1500);
  } catch {
    tab?.close();
    $('state').textContent = '接続を確認できません。起動時の URL から開き直してください。';
  } finally {
    pending = false;
    for (const button of buttons) button.disabled = false;
  }
}
for (const action of ['login', 'cancel', 'logout']) $(action).onclick = () => update(action);
$('refresh').onclick = () => update();
update();
