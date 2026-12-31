import { claudeSettings } from '../integrations/ai-session.mjs';
import { codex } from '../integrations/codex.mjs';
export async function handle({ c, method, url, body }, connection) {
  if (url.pathname !== '/api/ai-settings') return;
  if (method === 'GET' && url.search === '?summary')
    return { ...(connection ?? codex(c)).snapshot(), ...claudeSettings() };
  if (url.search) return;
  if (method === 'POST') {
    if (['setClaude', 'clearClaude', 'useEnvironment'].includes(body?.action))
      return claudeSettings(body);
    if (!['login', 'cancel', 'logout'].includes(body?.action) || Object.keys(body).length !== 1)
      throw new Error('操作を確認してください。');
  } else if (method !== 'GET') return;
  const status = await (connection ?? codex(c)).settings(
    method === 'POST' ? body.action : undefined,
  );
  return { ...status, ...claudeSettings() };
}
