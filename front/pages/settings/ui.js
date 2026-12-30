import { api } from '/static/api/client.js';
const byId = (id) => document.getElementById(id);
const choose = byId('choose-store'),
  folder = byId('store-folder'),
  check = byId('store-check');
const message = byId('store-status'),
  current = byId('current-store');
let preview;
async function request(action) {
  choose.disabled = folder.disabled = true;
  check.hidden = true;
  message.textContent = '確認中…';
  try {
    const body = { action };
    if (action === 'preview') body.folder = folder.value;
    if (action === 'move') Object.assign(body, preview, { current: current.textContent });
    const result = await api(
      '/api/projects/storage',
      action
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {},
    );
    message.textContent = '';
    if (result.cancelled) message.textContent = '変更を取り消しました。';
    else if (result.confirmation) {
      preview = result;
      byId('next-store').textContent = result.path;
      check.hidden = false;
      return;
    } else {
      current.textContent = result.path;
      if (result.restart) {
        message.textContent = '保存先を変更しました。すべてのサーバーを再起動してください。';
        return;
      }
    }
  } catch (error) {
    message.textContent = error.message;
  }
  choose.disabled = folder.disabled = !current.textContent;
}
choose.onclick = () => request('preview');
byId('move-store').onclick = () => request('move');
byId('cancel-store').onclick = () => request('cancel');
request();
