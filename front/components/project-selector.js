import { api } from '/static/api/client.js';

// 管理画面とナビは同じ初期状態から開始し、管理画面での保存後は応答で両方を更新する。
export const initialProjects = api('/api/projects');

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
  select.value = select.dataset.active = active?.id ?? '';
  select.disabled = !projects.length;
  status.textContent = active ? '' : 'プロジェクト管理で登録または選択してください。';
}
