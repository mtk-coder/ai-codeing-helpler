import { api } from '/static/api/client.js';
import {
  changes,
  fetchProjects,
  snapshot,
  notifying,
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
  const guide = document.createElement('div');
  guide.id = 'app-guide';
  const summary = document.createElement('button');
  summary.type = 'button';
  summary.setAttribute('aria-controls', guide.id);
  summary.textContent = '初回ガイド';
  function showGuide(open) {
    guide.hidden = !open;
    summary.setAttribute('aria-expanded', String(open));
  }
  summary.onclick = () => showGuide(guide.hidden);
  showGuide(false);
  guide.append(
    'プロジェクト管理で名前とフォルダを登録し、仕様書・観点表・規約を設定します。設計で実装計画を作り、タスクを選んで実装・レビューへ進みます。切替前に入力内容を保存してください。',
  );
  root.replaceChildren(label, status, summary, guide, nav);

  const links = [
    ['/projects', 'プロジェクト管理'],
    ['/design', '設計'],
    ['/tasks', 'タスク'],
    ['/implementation-chat', '実装チャット'],
    ['/', '実装・変更レビュー'],
    ['/inspection', '観点表'],
    ['/security', 'セキュリティ'],
    ['/testing', 'テスト'],
    ['/consistency', '文書整合性'],
    ['/ai-rules.html', 'AI指示・規約'],
    ['/ai-settings', 'AI接続設定'],
    ['/knowledge', 'ナレッジ'],
    ['/github', 'GitHub'],
  ];
  function renderLinks(paths) {
    const next = document.getElementById('next');
    next?.replaceChildren();
    nav.replaceChildren();
    for (const [path, text] of links) {
      if (!paths.includes(path)) continue;
      const link = document.createElement('a');
      link.href = path + location.hash;
      link.textContent = text;
      if (path === location.pathname) link.setAttribute('aria-current', 'page');
      nav.append(link);
      if (['/design', '/tasks', '/inspection', '/ai-rules.html'].includes(path))
        next?.append(link.cloneNode(true));
    }
  }
  renderLinks(['/projects', '/']);
  api('/api/pages').then(renderLinks, () => {
    nav.append('機能一覧を取得できません。');
  });
  let revision = 0;
  let switching = false;

  function refresh() {
    if (!switching && !notifying) loadProjects();
  }
  if (changes) changes.onmessage = refresh;
  document.addEventListener('ach:project-resync', refresh);
  document.defaultView.addEventListener('focus', refresh);
  document.defaultView.addEventListener('pageshow', (event) => {
    if (event.persisted) refresh();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh();
  });
  async function loadProjects(recovering = false) {
    const current = ++revision;
    select.disabled = true;

    publishProjectState('loading');

    try {
      const data = await fetchProjects();
      if (current !== revision) return;
      // 表示中の対象と異なる場合、古い画面には ready を通知しない。
      if (snapshot && snapshot.activeProjectId !== data.activeProjectId) {
        switching = true;
        location.reload();
        return;
      }

      if (!snapshot) showGuide(!data.activeProjectId);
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
    switching = true;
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
      changes?.postMessage('refresh');
      location.reload();
    } catch {
      publishProjectState('error');
      changes?.postMessage('refresh');
      switching = false;
      await loadProjects(true);
    }
  };
}
