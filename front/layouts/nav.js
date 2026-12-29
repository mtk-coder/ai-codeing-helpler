import { api } from '/static/api/client.js';
import {
  initialProjects,
  publishProjectState,
  showProjects,
} from '/static/components/project-selector.js';

const root = document.getElementById('app-nav');
if (root) {
  const nav = document.createElement('nav');
  nav.setAttribute('aria-label', '機能一覧');
  const label = document.createElement('label');
  label.append('作業プロジェクト');
  const select = document.createElement('select');
  select.disabled = true;
  select.id = 'app-project';
  label.append(select);
  const status = document.createElement('span');
  status.id = 'app-project-status';
  status.setAttribute('role', 'status');
  status.textContent = '読み込み中…';
  root.replaceChildren(label, status, nav);

  const links = [
    ['/projects', 'プロジェクト管理'],
    ['/design', '設計'],
    ['/tasks', 'タスク'],
    ['/', '実装・変更レビュー'],
    ['/inspection', '観点表'],
    ['/security', 'セキュリティ'],
    ['/testing', 'テスト'],
    ['/consistency', '文書整合性'],
    ['/ai-rules.html', 'AI指示・規約'],
    ['/knowledge', 'ナレッジ'],
  ];
  function renderLinks(paths) {
    nav.replaceChildren();
    for (const [path, text] of links) {
      if (!paths.includes(path)) continue;
      const link = document.createElement('a');
      link.href = path + location.hash;
      link.textContent = text;
      if (path === location.pathname) link.setAttribute('aria-current', 'page');
      nav.append(link);
    }
  }
  renderLinks(['/projects', '/']);
  api('/api/pages').then(renderLinks, () => {
    nav.append('機能一覧を取得できません。');
  });
  let revision = 0;
  async function loadProjects(recovering = false) {
    const current = ++revision;
    select.disabled = true;
    publishProjectState('loading');
    try {
      const data = await (recovering ? api('/api/projects') : initialProjects());
      if (current !== revision) return;
      showProjects(data);
      if (recovering) {
        status.textContent =
          '切り替えに失敗したため、作業対象を再取得しました。' + status.textContent;
        select.focus();
      }
    } catch {
      if (current !== revision) return;
      select.replaceChildren();
      status.textContent = 'プロジェクトを取得できません。起動時のURLから開き直してください。';
      publishProjectState('error');
    }
  }
  loadProjects();
  select.onchange = async () => {
    const id = select.value;
    if (!id || select.disabled) return;
    ++revision;
    select.disabled = true;
    publishProjectState('switching');
    status.textContent = '切り替え中…';
    try {
      await api('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'switch', id }),
      });
      location.reload();
    } catch {
      publishProjectState('error');
      await loadProjects(true);
    }
  };
}
