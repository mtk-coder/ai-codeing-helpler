import { api } from '/static/api/client.js';

export const fetchProjects = () => api('/api/projects', { cache: 'no-store' });
export let snapshot;
const Channel = document.defaultView.BroadcastChannel;
export const changes = Channel && new Channel('ach:projects');

export let notifying = false;
export function publishProjectState(state, id = '') {
  const root = document.getElementById('app-nav');
  if (!root) return;
  root.dataset.projectState = state;
  root.dataset.activeProjectId = state === 'ready' ? id : '';
  notifying = true;
  try {
    root.dispatchEvent(
      new document.defaultView.CustomEvent('ach:project-state', { bubbles: true }),
    );
  } finally {
    notifying = false;
  }
}

export function showProjects({ projects, activeProjectId }) {
  const select = document.getElementById('app-project');
  if (!select) return;
  const status = document.getElementById('app-project-status');
  const active = projects.find((p) => p.id === activeProjectId);
  if (activeProjectId != null && !active) throw new Error('選択中のプロジェクトが見つかりません。');
  snapshot = { projects, activeProjectId };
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
    if (!projects.some((p) => p.id !== id && p.name === name)) item.label = name;
    select.append(item);
  }
  select.value = active?.id ?? '';
  select.disabled = !projects.length;
  select.title = active?.directory ?? '';
  status.textContent = active ? '' : 'プロジェクト管理で登録または選択してください。';
  publishProjectState('ready', select.value);
}
