import { api } from '/static/api/client.js';

const byId = (id) => document.getElementById(id);
const form = byId('profile');
const input = byId('display-name');
const save = byId('save-name');
const status = byId('name-status');
let saved;

function show(text, state = '') {
  status.textContent = text;
  status.dataset.state = state;
}
function current(name) {
  saved = name ?? '';
  byId('current-name').textContent = name ?? '未設定（名前なしで記録します）';
}
async function load() {
  show('読み込み中…');
  try {
    const { displayName, limit } = await api('/api/display-name', { cache: 'no-store' });
    current(displayName);
    input.maxLength = limit;
    input.value = input.defaultValue = saved;
    input.disabled = save.disabled = false;
    show('');
  } catch (error) {
    show('表示名を読み込めません。' + error.message, 'error');
  }
}
form.onsubmit = async (event) => {
  event.preventDefault();
  if (save.disabled) return;
  save.disabled = true;
  show('保存中…');
  try {
    const { displayName } = await api('/api/display-name', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: input.value }),
    });
    current(displayName);
    input.value = input.defaultValue = saved;
    form.dispatchEvent(new document.defaultView.Event('ach:saved', { bubbles: true }));
    show(
      displayName
        ? '保存しました。これからの記録に「' + displayName + '」と残します。'
        : '保存しました。これからは名前なしで記録します。',
      'done',
    );
  } catch (error) {
    show(
      error.status
        ? error.message
        : '保存の結果を確認できません。再読み込みして、今の表示名を確かめてください。',
      'error',
    );
  }
  save.disabled = false;
  save.focus();
};
load();
