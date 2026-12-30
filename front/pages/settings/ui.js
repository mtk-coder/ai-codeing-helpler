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

let config,
  loadVersion = 0;
async function tools(save = false) {
  const version = ++loadVersion;
  const fields = byId('tool-fields'),
    list = byId('tool-list'),
    status = byId('tool-status');
  fields.disabled = true;
  status.textContent = save ? '保存中…' : '確認中…';
  try {
    let options = {};
    if (save) {
      const { projectId, selectionRevision, revision } = config;
      const disabled = Array.from(fields.querySelectorAll('input:not(:checked)'), (e) => e.value);
      const tests = JSON.parse(byId('tool-tests').value);
      options = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, selectionRevision, revision, disabled, tests }),
      };
    }
    const data = await api('/api/implementation/tools', options);
    if (version !== loadVersion) return;
    config = data;
    byId('tool-project').textContent = '作業案件　' + data.name + ' · ' + data.projectId;
    list.replaceChildren();
    const sources = byId('tool-sources');
    sources.replaceChildren();
    for (const tool of [...data.tools, ...data.sourceSwitches]) {
      const row = document.createElement('div'),
        label = document.createElement('label'),
        toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.value = tool.name;
      toggle.checked = !data.disabled.includes(tool.name);
      label.append(toggle, ' ' + tool.name + ' · ' + tool.requirement + '　' + tool.description);
      const details = document.createElement('details'),
        summary = document.createElement('summary');
      summary.textContent = '処理内容';
      summary.setAttribute('aria-label', tool.name + ' の処理内容');
      details.append(summary, tool.detail);
      row.append(label, details);
      (data.tools.includes(tool) ? list : sources).append(row);
    }
    byId('tool-tests').value = JSON.stringify(data.tests, null, 2);
    fields.disabled = false;
    status.textContent = save ? 'Tool設定を保存しました。' : '';
  } catch (error) {
    if (version !== loadVersion) return;
    status.textContent =
      (save ? '保存を確認できません。再読込してください。' : '') +
      (error instanceof SyntaxError ? 'テスト定義の JSON を確認してください。' : error.message);
    if (error instanceof SyntaxError) fields.disabled = false;
  }
}
byId('save-tools').onclick = () => tools(true);
byId('reload-tools').onclick = () => tools();
document.addEventListener('ach:project-state', () => tools());
tools();
