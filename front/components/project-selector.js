import { api } from '/static/api/client.js';

// 管理画面とナビは同じ初期状態から開始し、管理画面での保存後は応答で両方を更新する。
let initial;
export function initialProjects() {
  return (initial ??= api('/api/projects'));
}

export function publishProjectState(state, id = '') {
  const root = document.getElementById('app-nav');
  if (!root) return;
  root.dataset.projectState = state;
  root.dataset.activeProjectId = state === 'ready' ? id : '';
  root.dispatchEvent(new document.defaultView.CustomEvent('ach:project-state', { bubbles: true }));
}

export function showProjects({ projects, activeProjectId }) {
  const select = document.getElementById('app-project');
  if (!select) return;
  const status = document.getElementById('app-project-status');
  const active = projects.find((p) => p.id === activeProjectId);
  select.replaceChildren();
  if (!active) {
    const empty = document.createElement('option');
    empty.textContent = '未選択';
    empty.value = '';
    empty.disabled = true;
    select.append(empty);
  }
  for (const { id, name, directory } of projects) {
    const item = document.createElement('option');
    item.value = id;
    item.textContent = name + ' — ' + directory;
    select.append(item);
  }
  select.value = active?.id ?? '';
  select.disabled = !projects.length;
  status.textContent = active ? '' : 'プロジェクト管理で登録または選択してください。';
  publishProjectState('ready', select.value);
}
