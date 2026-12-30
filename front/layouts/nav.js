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
  const node = (tag, className, text = '') =>
    Object.assign(document.createElement(tag), { className, textContent: text });
  root.setAttribute('role', 'banner');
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
    'まずプロジェクト管理で名前とフォルダを登録し、資料を設定します。「設計資料・実装計画」で計画を作成してください。工程は自由に移動できます。実際の進捗は「タスク確認」に表示されます。切替前に入力を保存してください。',
  );
  const skip = document.createElement('button');
  skip.type = 'button';
  skip.textContent = '作業欄へ ↓';
  skip.className = 'skip';
  skip.onclick = () => focusStep(nav.querySelector('[aria-current=page]')?.dataset.step);
  const menu = node('button', 'menu-toggle', 'メニュー');
  menu.type = 'button';
  menu.setAttribute('aria-haspopup', 'dialog');
  menu.setAttribute('aria-expanded', 'false');
  const drawer = node('dialog', '');
  drawer.id = 'app-drawer';
  drawer.setAttribute('aria-labelledby', 'app-drawer-title');
  const heading = node('strong', '', '機能メニュー');
  heading.id = 'app-drawer-title';
  const close = node('button', '', '閉じる');
  close.type = 'button';
  close.autofocus = true;
  const drawerNav = node('nav', '');
  drawerNav.setAttribute('aria-label', '工程と共通操作');
  const top = node('div', 'drawer-title');
  top.append(heading, close);
  drawer.append(top, drawerNav);
  menu.onclick = () => {
    document.body.append(drawer);
    drawer.showModal();
    drawer.scrollTop = 0;
    menu.setAttribute('aria-expanded', 'true');
  };
  close.onclick = () => drawer.close();
  drawer.onclose = () => {
    if (drawer.open) return;
    menu.setAttribute('aria-expanded', 'false');
    drawer.remove();
  };
  const bar = node('nav', 'app-bar');
  bar.setAttribute('aria-label', 'ヘッダーメニュー');
  const brand = node('strong', 'brand');
  bar.append(menu, brand, label, summary, skip);
  root.replaceChildren(bar, status, guide, nav);
  const footer = node('footer', '');
  footer.id = 'app-footer';
  const bottom = node('nav', '');
  bottom.setAttribute('aria-label', 'フッターメニュー');
  const back = node('button', '', 'ページ上部へ');
  back.type = 'button';
  back.onclick = () => {
    menu.focus();
    root.scrollIntoView();
  };
  footer.append(node('strong', '', '変更レビュー'), bottom, back);
  document.body.append(footer);

  const chat = '/implementation-chat';
  const stages = ['設計', '実装', 'テスト'];
  // 同じ画面内の工程は入力を残したまま移動する。閲覧で進捗は変更しない。
  const steps = [
    [
      'setup',
      '/projects',
      '資料・規約の登録',
      '案件を登録し、資料の初期設定で仕様書・観点表・規約を選びます。',
      '#setup',
      'プロジェクト管理',
    ],
    ['tasks', '/tasks', 'タスク確認', '計画を選び、対象のタスクと依存関係を確認します。', '#plan'],
    [
      'impact',
      chat,
      '影響分析',
      'タスクと対象ファイルを確認し、影響を分析して保存します。',
      '#files',
    ],
    [
      'request',
      chat,
      '指示と仕様照合',
      '依頼文を入力し、意味照合の送信内容を確認します。',
      '#request',
      '実装チャット',
    ],
    [
      'choose',
      chat,
      '候補選択',
      '照合結果から候補を選びます。候補がない場合は依頼文を見直します。',
      '#comparison, #history',
    ],
    [
      'approve',
      chat,
      '差分確認・承認',
      '履歴で変更案を選び、差分と反映先を確認して承認します。',
      '#approval:not(:empty), #history',
    ],
    [
      'test',
      '/testing',
      'テスト設計',
      '変更案・設計資料・観点を選び、ケースを生成します。',
      '#builder summary',
    ],
    [
      'record',
      '/testing',
      '手動実行・結果記録',
      'ケースの手順に沿って手動で実行し、実測値を記録します。',
      '#cases',
    ],
    [
      'results',
      '/testing',
      '結果確認・修正',
      '実行履歴の差分と修正案を確認し、修正が必要なら実装に戻ります。',
      '#counts',
    ],
  ];
  const tools = [
    ['/design', '設計資料・実装計画', 0],
    ['/inspection', '観点表', 0],
    ['/ai-rules.html', 'AI指示・規約', 0],
    ['/consistency', '文書整合性', 0],
    ['/', '実装・変更レビュー', 5],
    ['/security', 'セキュリティ', 5],
  ];
  const settings = document.getElementById('app-settings');
  const managed = [
    ['/settings', '設定'],
    ['/knowledge', 'ナレッジ'],
    ['/github', 'GitHub'],
    ['/ai-settings', 'AI接続設定'],
  ];
  const view = document.defaultView;
  let available = ['/projects', '/'];

  const approvalLabels = {
    unknown: '承認状態を確認できていません',
    empty: '変更案なし',
    pending: '未承認',
    partial: '部分承認済み・残りは承認待ち',
    approved: '全ブロック承認済み',
  };
  function updateReview() {
    const label = nav.querySelector('.approval-state');
    if (!label) return;
    const state = root.dataset.review;
    label.textContent = '選択タスクの変更案　' + (approvalLabels[state] ?? approvalLabels.unknown);
    const test = nav.querySelector('.move[data-step=test]');
    const approved = state === 'approved';
    if (test) {
      test.textContent = approved ? 'テスト設計へ進む' : 'テスト設計を見る';
      test.classList.toggle('primary', approved);
    }
    nav.querySelector('.check-diff').classList.toggle('primary', !approved || !test);
  }
  root.addEventListener('ach:review', updateReview);

  function renderLinks(paths) {
    available = paths;
    const next = document.getElementById('next');
    next?.replaceChildren();
    const track = node('ol', 'track');
    const common = node('div', 'common');
    const references = node('div', 'app-links');
    const utilities = node('div', 'app-links');
    references.append(node('strong', '', '設計資料'));
    utilities.append(node('strong', '', '共通操作'));
    const path = location.pathname;
    const query = new URLSearchParams(location.search);
    const managedPage = managed.find(([url]) => url === path);
    const tool = managedPage ?? tools.find(([url]) => url === path);
    const direct = steps.findIndex(([key, url]) => url === path && key === query.get('step'));
    const current = tool
      ? tool[2]
      : direct >= 0
        ? direct
        : path === chat
          ? 3
          : steps.findIndex(([, url]) => url === path);
    const entries = new Map();
    const anchor = (url, title) => {
      const link = node('a', '', title);
      link.href = url + location.hash;
      return link;
    };
    for (const [index, stage] of stages.entries()) {
      const row = node('li', 'stage');
      const title = node('strong', 'stage-title');
      title.append(node('span', 'number', String(index + 1)), stage);
      row.append(title);
      for (let i = index * 3; i < index * 3 + 3; i++) {
        const [key, page, name, , , screen] = steps[i];
        const url = key === 'approve' && !paths.includes(chat) ? '/' : page;
        if (!paths.includes(url)) continue;
        const link = anchor(url + (url === chat || url === '/testing' ? '?step=' + key : ''), name);
        link.dataset.step = key;
        if (screen) link.append(node('small', '', screen));
        if (i === current) {
          row.classList.add('here');
          link.setAttribute('aria-current', tool ? 'step' : 'page');
        }
        entries.set(i, link);
        row.append(link);
        if (url === '/tasks') next?.append(anchor(url, 'タスク'));
      }
      if (row.childElementCount <= 1) continue;
      if ((steps[current] || path === '/settings') && !row.classList.contains('here')) {
        const toggle = node('button', 'expand', stage);
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', 'false');
        toggle.onclick = () => {
          toggle.setAttribute(
            'aria-expanded',
            String(toggle.getAttribute('aria-expanded') !== 'true'),
          );
        };
        title.lastChild.replaceWith(node('span', 'wide-title', stage), toggle);
      }
      track.append(row);
    }
    for (const [url, title, stage] of tools) {
      if (!paths.includes(url)) continue;
      const link = anchor(url, title);
      if (url === path) link.setAttribute('aria-current', 'page');
      (stage === 0 ? references : utilities).append(link);
      if (['/design', '/inspection', '/ai-rules.html'].includes(url))
        next?.append(anchor(url, title));
    }
    const controls = node('div', 'directions');
    const hint = node('div', 'hint');
    hint.setAttribute('role', 'status');
    const step = steps[current];
    const where = step
      ? stages[Math.floor(current / 3)] + ' / ' + step[2]
      : managedPage
        ? '設定'
        : '共通操作';
    hint.append(
      node(
        'strong',
        '',
        '閲覧中　' + where + (tool && path !== '/' && path !== '/settings' ? ' ・ ' + tool[1] : ''),
      ),
    );
    if (path === '/') hint.append(node('span', 'approval-state'));
    else if (!tool && step) hint.append(node('span', '', step[3]));
    else if (tool) hint.append(node('span', '', '作業に戻るには、目的の工程を選んでください。'));
    controls.append(hint);
    const move = (i, prefix) => {
      const target = entries.get(i);
      if (!target) return;
      const link = node('a', 'move', prefix + steps[i][2]);
      link.href = target.href;
      link.dataset.step = steps[i][0];
      controls.append(link);
    };
    const indices = [...entries.keys()];
    if (tool && current === 0 && entries.has(current)) move(current, '← 戻る　');
    else if (current > 0)
      move(
        indices.findLast((i) => i < current),
        '← 戻る　',
      );
    if (current == null && paths.includes('/')) {
      controls.append(anchor('/', '← ダッシュボードに戻る'));
    }
    if (path === '/') {
      const check = node('button', 'check-diff', '差分を確認する');
      check.type = 'button';
      check.onclick = () => {
        const target = ['blocks-title', 'review-label', 'impl-title']
          .map((id) => document.getElementById(id))
          .find((el) => el?.getClientRects().length);
        if (!target) return;
        target.tabIndex = -1;
        target.focus();
        target.scrollIntoView({ block: 'start' });
      };
      controls.append(check);
    }
    if (current === 8) move(entries.has(3) ? 3 : 5, '修正へ　');
    else
      move(
        indices.find((i) => i > (current ?? -1)),
        '次へ　',
      );
    nav.replaceChildren(track, controls);
    for (const group of [references, utilities]) {
      if (group.childElementCount > 1) common.append(group);
    }
    if (common.childElementCount) nav.append(common);

    // 導入済みの画面と認証フラグメントを各メニューで共有する。
    drawerNav.replaceChildren();
    for (const [index, stage] of stages.entries()) {
      const links = [...entries].filter(([i]) => Math.floor(i / 3) === index);
      if (links.length) drawerNav.append(node('strong', '', stage));
      for (const [, link] of links) drawerNav.append(link.cloneNode(true));
    }
    for (const group of common.children) drawerNav.append(group.cloneNode(true));
    if (paths.includes('/settings')) {
      const button = node('button', 'settings-button', '設定');
      button.type = 'button';
      const icon = node('span', 'gear', '⚙︎');
      icon.setAttribute('aria-hidden', 'true');
      button.prepend(icon);
      button.onclick = () => {
        if (path === '/settings') {
          drawer.close();
          focusStep();
        } else if (leavePage()) {
          drawer.close();
          location.assign('/settings' + location.hash);
        }
      };
      drawerNav.append(button);
    }
    if (settings) {
      for (const link of settings.querySelectorAll('[data-page]')) {
        link.hidden = !paths.includes(link.dataset.page);
        if (!link.hidden) link.href = link.dataset.page + location.hash;
        else link.removeAttribute('href');
      }
      for (const section of settings.querySelectorAll('section'))
        section.hidden = !section.querySelector('a[href]');
    }
    brand.replaceChildren(paths.includes('/') ? anchor('/', 'ダッシュボード') : '変更レビュー');
    bottom.replaceChildren();
    for (const [url, title] of [
      ['/', 'ダッシュボード'],
      ['/projects', '案件管理'],
      ['/tasks', 'タスク一覧'],
      ['/settings', '設定'],
    ]) {
      if (!paths.includes(url)) continue;
      const link = anchor(url, title);
      if (url === path) link.setAttribute('aria-current', 'page');
      bottom.append(link);
    }
    if (managedPage && path !== '/settings' && paths.includes('/settings'))
      controls.append(anchor('/settings', '設定に戻る'));
    if (path === '/') updateReview();
    else if (current === 5 && entries.has(6))
      controls.querySelector('[data-step=test]').textContent = 'テスト設計を見る';
  }

  function focusStep(key) {
    const step = steps.find(([id]) => id === key);

    if (key === 'test' && document.getElementById('builder'))
      document.getElementById('builder').open = true;
    const target =
      step?.[4]
        .split(', ')
        .map((s) => document.querySelector(s))
        .find((el) => el?.getClientRects().length) ?? document.querySelector('main h1');
    if (!target) return;
    if (target.tabIndex < 0) target.tabIndex = -1;
    target.focus();
    target.scrollIntoView({ block: 'center' });
  }

  let edited = false;
  document.querySelector('main')?.addEventListener('input', ({ target }) => {
    if (
      target.matches('textarea, input:not([type=checkbox], [type=radio]), form select, form input')
    )
      edited = true;
  });
  function leavePage(detail = 'navigate') {
    if (['/projects', '/tasks'].includes(location.pathname))
      return document.dispatchEvent(
        new view.CustomEvent('ach:before-leave', { cancelable: true, detail }),
      );
    return !edited || view.confirm('未保存の入力がある場合は失われます。移動しますか？');
  }
  // 各画面で照合済みの選択を優先する。ルート画面は既存の taskId 単独 URL に限定。
  function destination(link) {
    const projectId = root.dataset.activeProjectId;
    if (!projectId || ![chat, '/', '/testing', '/tasks'].includes(link.pathname)) return;
    const query = new URLSearchParams(location.search);
    const same = query.get('projectId') === projectId;
    const picker = document.getElementById('task');
    let taskId = picker?.value;
    let planId = picker?.selectedOptions?.[0]?.dataset.planId;
    if (location.pathname === '/tasks') {
      taskId = document.querySelector('#list button[aria-current=true]')?.value;
      planId = document.getElementById('plan')?.value;
    } else if (location.pathname === '/testing' && same) {
      taskId = query.get('taskId');
      planId = query.get('planId');
    } else if (location.pathname === chat && same && taskId === query.get('taskId')) {
      planId = query.get('planId');
    }
    if (!taskId || (link.pathname === '/tasks' && !planId)) return;
    if (
      link.pathname === '/' &&
      !/^TASK-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(taskId)
    )
      return;
    const url = new URL(link.href);
    if (link.pathname !== '/') {
      url.searchParams.set('projectId', projectId);
      if (planId) url.searchParams.set('planId', planId);
    }
    url.searchParams.set('taskId', taskId);
    return url;
  }

  function navigate(event) {
    const link = event.target.closest('a');
    if (
      !link ||
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    if (link.pathname !== location.pathname) {
      if (!leavePage()) {
        event.preventDefault();
        return;
      }
      if (drawer.open) drawer.close();
      const url = destination(link);
      if (url) {
        event.preventDefault();
        location.assign(url.href);
      }
      return;
    }
    event.preventDefault();
    if (drawer.open) drawer.close();
    if (
      link.dataset.step &&
      new URL(link.href).searchParams.get('step') !==
        new URLSearchParams(location.search).get('step') &&
      [chat, '/testing'].includes(location.pathname)
    ) {
      const url = new URL(location.href);
      url.searchParams.set('step', link.dataset.step);
      view.history.pushState(null, '', url);
      renderLinks(available);
    }
    focusStep(link.dataset.step);
  }
  for (const target of [root, drawer, footer]) target.addEventListener('click', navigate);
  view.addEventListener('popstate', () => renderLinks(available));
  document.addEventListener('ach:workflow', ({ detail }) => {
    if (!steps.some(([key, path]) => key === detail && path === location.pathname)) return;
    const url = new URL(location.href);
    url.searchParams.set('step', detail);
    view.history.replaceState(null, '', url);
    renderLinks(available);
  });
  renderLinks(available);
  api('/api/pages').then(renderLinks, () => {
    nav.append('機能一覧を取得できません。');
  });
  let revision = 0;
  let switching = false;

  function reloadProject() {
    // 別案件の同名タスクに引き継がない。認証用フラグメントと工程は維持する。
    if ([chat, '/testing', '/tasks', '/'].includes(location.pathname)) {
      const url = new URL(location.href);
      url.searchParams.delete('taskId');
      url.searchParams.delete('projectId');
      url.searchParams.delete('planId');
      view.history.replaceState(null, '', url);
    }
    location.reload();
  }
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
        reloadProject();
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
    if (
      (['/projects', '/tasks'].includes(location.pathname) ||
        (location.pathname === chat && document.getElementById('request')?.value)) &&
      !leavePage('switch')
    ) {
      select.value = snapshot.activeProjectId ?? '';
      return;
    }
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
      reloadProject();
    } catch {
      publishProjectState('error');
      changes?.postMessage('refresh');
      switching = false;
      await loadProjects(true);
    }
  };
}
