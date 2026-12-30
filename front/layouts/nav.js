import { screens, route, resolveScreen, showScreen, parameter } from '/static/layouts/routes.js';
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

  const path = location.pathname === '/' && location.search ? '/review' : location.pathname;
  const main = document.querySelector('main');
  const originalTitle = document.title;
  const local = node('nav', 'screen-links');
  local.setAttribute('aria-label', '作業の切り替え');
  if (screens.has(path)) main?.querySelector('h1')?.closest('header, .bar')?.after(local);
  const home = document.getElementById('destinations');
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
      '#files, #scope',
    ],
    [
      'chat',
      chat,
      '実装チャット',
      '同じ会話で依頼の照合、候補選択、差分の確認と承認を進めます。',
      '#request',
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
  const stageSteps = [[0, 1, 2], [3], [4, 5, 6]];
  const tools = [
    ['/design', '設計資料・実装計画', 0],
    ['/inspection', '観点表', 0],
    ['/ai-rules.html', 'AI指示・規約', 0],
    ['/consistency', '文書整合性', 0],
    ['/review', '実装・変更レビュー', 3],
    ['/security', 'セキュリティ', 3],
  ];
  const settings = document.getElementById('app-settings');
  const managed = [
    ['/settings', '設定'],
    ['/knowledge', 'ナレッジ'],
    ['/github', 'GitHub'],
    ['/ai-settings', 'AI接続設定'],
  ];
  const view = document.defaultView;
  let available = ['/projects', '/', '/review'];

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

    const query = new URLSearchParams(location.search);
    const screen = resolveScreen(path, query);
    const managedPage = managed.find(([url]) => url === path);
    const tool =
      path === '/' ? ['/', 'ダッシュボード'] : (managedPage ?? tools.find(([url]) => url === path));
    const direct = steps.findIndex(([key, url]) => url === path && key === screen);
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
      for (const i of stageSteps[index]) {
        const [key, page, name, , , screen] = steps[i];
        const url = key === 'chat' && !paths.includes(chat) ? '/review' : page;
        if (!paths.includes(url)) continue;
        const link = anchor(
          route(url, url === '/review' ? 'blocks' : parameter(url) === 'step' ? key : undefined),
          url === '/review' ? '変更レビュー' : name,
        );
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
      const link = anchor(route(url), title);
      if (url === path) link.setAttribute('aria-current', 'page');
      (stage === 0 ? references : utilities).append(link);
      if (['/design', '/inspection', '/ai-rules.html'].includes(url))
        next?.append(anchor(url, title));
    }
    const controls = node('div', 'directions');
    const hint = node('div', 'hint');
    hint.setAttribute('role', 'status');
    const step = steps[current];
    const where =
      path === '/'
        ? 'ダッシュボード'
        : step
          ? stages[stageSteps.findIndex((indices) => indices.includes(current))] + ' / ' + step[2]
          : managedPage
            ? '設定'
            : '共通操作';
    hint.append(
      node(
        'strong',
        '',
        '閲覧中　' +
          where +
          (tool && path !== '/' && path !== '/settings' ? ' ・ ' + tool[1] : '') +
          (screen && parameter(path) === 'view' ? ' ・ ' + screens.get(path)[screen] : ''),
      ),
    );
    if (path === '/review') hint.append(node('span', 'approval-state'));
    else if (!tool && step) hint.append(node('span', '', step[3]));
    else if (tool) hint.append(node('span', '', '作業に戻るには、目的の工程を選んでください。'));
    controls.append(hint);
    const move = (i, prefix) => {
      const target = entries.get(i);
      if (!target) return;
      const link = node(
        'a',
        'move',
        prefix + (i === 3 && !paths.includes(chat) ? '変更レビュー' : steps[i][2]),
      );
      link.href = target.href;
      link.dataset.step = steps[i][0];
      controls.append(link);
    };
    const indices = [...entries.keys()];
    if (tool && entries.has(current) && (current === 0 || paths.includes(chat)))
      move(current, '← 戻る　');
    else if (current > 0)
      move(
        indices.findLast((i) => i < current),
        '← 戻る　',
      );
    if (current == null && path !== '/' && paths.includes('/')) {
      controls.append(anchor('/', '← ダッシュボードに戻る'));
    }
    if (path === '/review') {
      const check = node('button', 'check-diff', '差分を確認する');
      check.type = 'button';
      check.onclick = () => {
        changeScreen('blocks');
        document.getElementById('blocks-title')?.focus();
      };
      controls.append(check);
    }
    if (current === 6) move(3, '修正へ　');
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
      const links = [...entries].filter(([i]) => stageSteps[index].includes(i));
      if (links.length) drawerNav.append(node('strong', '', stage));
      for (const [, link] of links) drawerNav.append(link.cloneNode(true));
    }
    if (paths.includes('/')) drawerNav.append(anchor('/', 'ダッシュボード'));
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
          changeScreen('menu');
          focusStep();
        } else if (leavePage()) {
          drawer.close();
          location.assign(route('/settings') + location.hash);
        }
      };
      drawerNav.append(button);
    }
    if (settings) {
      for (const link of settings.querySelectorAll('[data-page]')) {
        link.hidden = !paths.includes(link.dataset.page);
        if (!link.hidden) link.href = route(link.dataset.page) + location.hash;
        else link.removeAttribute('href');
      }
      for (const section of settings.querySelectorAll('section'))
        section.hidden = !section.querySelector('a[href]');
    }
    if (home) {
      home.replaceChildren();
      for (const [page, key, name, description] of [
        ['/projects', 'manage', '案件管理', 'フォルダと作業対象を選択'],
        ['/projects', 'materials', '資料登録', '仕様書・規約・観点表を準備'],
        ['/design', 'plans', '実装計画', '設計資料を工程に分割'],
        ['/tasks', 'list', 'タスク確認', '進捗と依存関係を確認'],
        ['/tasks', 'branches', 'Branch Tree', '履歴と予定を確認'],
        [chat, 'chat', '実装チャット', '仕様照合から差分の承認まで'],
        ['/review', 'impact', '実装支援', '影響分析と変更案の登録'],
        ['/review', 'blocks', '部分承認', 'タスクの差分を確認'],
        ['/review', 'cli', '工程承認', 'CLI の計画を順に確認'],
        ['/review', 'git', 'Git 状態', 'ステージ済み・未ステージの差分'],
        ['/testing', 'test', 'テスト設計', 'ケースを作成して結果を記録'],
        ['/settings', 'menu', '設定', '接続・ナレッジ・保存先'],
      ]) {
        if (!paths.includes(page)) continue;
        const link = anchor(route(page, key), name);
        link.append(node('span', '', description));
        home.append(link);
      }
    }
    local.replaceChildren();
    for (const [key, title] of Object.entries(screens.get(path) ?? {})) {
      const link = anchor(route(path, key), title);
      link.dataset.screen = key;
      if (screen === key) link.setAttribute('aria-current', 'page');
      local.append(link);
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
      const link = anchor(route(url), title);
      if (url === path) link.setAttribute('aria-current', 'page');
      bottom.append(link);
    }
    if (managedPage && path !== '/settings' && paths.includes('/settings'))
      controls.append(anchor('/settings', '設定に戻る'));
    if (path === '/review') updateReview();
    else if (current === 3 && entries.has(4))
      controls.querySelector('[data-step=test]').textContent = 'テスト設計を見る';
  }

  const reviewTargets = { impact:'impl-title', proposal:'proposal-title', blocks:'blocks-title', cli:'cli-title', git:'summary-label' };
  function focusStep(key) {
    const step = steps.find(([id]) => id === key);

    if (key === 'test' && document.getElementById('builder'))
      document.getElementById('builder').open = true;
    const target =
      (path === '/review' && reviewTargets[key]
        ? document.getElementById(reviewTargets[key])
        : null) ??
      step?.[4]
        .split(', ')
        .map((s) => document.querySelector(s))
        .find((el) => el?.getClientRects().length) ?? document.querySelector('main h1');
    if (!target) return;
    if (target.tabIndex < 0) target.tabIndex = -1;
    target.focus();
    target.scrollIntoView({ block: 'center' });
  }

  // 変更を戻した入力や保存後に残る値は、破棄確認の対象にしない。
  const edits = new WeakSet();
  const edited = () => main && [...main.querySelectorAll('input,textarea,select')].some(field => edits.has(field) &&
    (field.type === 'file' ? field.files.length > 0 :
      field.type === 'checkbox' || field.type === 'radio' ? field.checked !== field.defaultChecked :
      field.tagName === 'SELECT' || field.value !== field.defaultValue));
  document.querySelector('main')?.addEventListener('input', ({ target }) => {
    if (
      target.matches('textarea, input:not([type=checkbox], [type=radio]), form select, form input')
    )
      edits.add(target);
  });
  main?.addEventListener('ach:saved', ({ target }) => {
    for (const field of target.elements) edits.delete(field);
  });
  function leavePage(detail = 'navigate') {
    if (['/projects', '/tasks'].includes(location.pathname))
      return document.dispatchEvent(
        new view.CustomEvent('ach:before-leave', { cancelable: true, detail }),
      );
    return !edited() || view.confirm('未保存の入力がある場合は失われます。移動しますか？');
  }
  // 各画面で照合済みの選択を優先する。案件を越えて選択を引き継がない。
  function destination(link) {
    const projectId = root.dataset.activeProjectId;
    if (!projectId || ![chat, '/review', '/testing', '/tasks'].includes(link.pathname)) return;
    const verified = document.getElementById('workspace')?.dataset;
    const picker = document.getElementById('task');
    let taskId = picker?.value;
    let planId = picker?.selectedOptions?.[0]?.dataset.planId;
    if (location.pathname === '/tasks') {
      taskId = document.querySelector('#list button[aria-current=true]')?.value;
      planId = document.getElementById('plan')?.value;
    } else if (path === '/testing' && verified?.projectId === projectId) {
      taskId = verified.taskId;
      planId = verified.planId;
    }
    if (
      (!taskId && !planId) ||
      (link.pathname === '/tasks' && !planId) ||
      (!taskId && link.pathname !== '/tasks')
    )
      return;
    const url = new URL(link.href);
    url.searchParams.set('projectId', projectId);
    if (planId) url.searchParams.set('planId', planId);
    else url.searchParams.delete('planId');
    if (taskId) url.searchParams.set('taskId', taskId);
    else url.searchParams.delete('taskId');
    return url;
  }

  // 文書内では照合済みの選択と下書きを共有し、古い履歴の ID に戻さない。
  function syncSelection() {
    if (![chat, '/review', '/tasks'].includes(path)) return;
    const url = new URL(location.href);
    url.pathname = path;
    const selected = destination(url);
    if (selected && selected.href !== location.href) view.history.replaceState(null, '', selected);
  }
  document.addEventListener('ach:selection', syncSelection);

  function changeScreen(key) {
    if (!Object.hasOwn(screens.get(path) ?? {}, key)) return;
    const url = new URL(location.href);
    url.pathname = path;
    if (path === '/testing' && document.getElementById('workspace')?.dataset.invalidSelection) {
      location.assign(route(path, key) + location.hash);
      return;
    }
    if (key === 'chat') url.searchParams.delete('step');
    else url.searchParams.set(parameter(path), key);
    const target = destination(url) ?? url;
    if (target.href !== location.href) view.history.pushState(null, '', target);
    showScreen(path, key);
    renderLinks(available);
  }

  let navigation = 0;
  async function navigate(event) {
    const link = event.target.closest('a[href]');
    if (
      !link ||
      link.origin !== location.origin ||
      link.hasAttribute('download') ||
      (link.target && link.target !== '_self') ||
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    // 切替中は作業欄が閉じ、元の承認ボタンの位置に別のリンクが移動する場合がある。
    if (switching) {
      event.preventDefault();
      return;
    }
    const attempt = ++navigation;
    if (link.pathname !== path || path === '/design' || main?.inert) {
      // テスト読込直後に前の工程へ戻る場合も、照合済みの ID だけで移動する。
      const workspace = path === '/testing' && document.getElementById('workspace');
      if (workspace?.selectionReady && workspace.hidden && [chat, '/tasks', '/review'].includes(link.pathname)) {
        event.preventDefault();
        const pending = workspace.selectionReady;
        await pending;
        if (navigation !== attempt || pending !== workspace.selectionReady) return;
        if (leavePage()) location.assign(destination(link)?.href ?? link.href);
        return;
      }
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
    const key = resolveScreen(path, new URL(link.href).searchParams);
    if (key) changeScreen(key);
    focusStep(path === '/review' ? key : link.dataset.step ?? key);
  }
  // 本文の動的リンクも同じ経路で確認する。再描画でリンクが外れる前に一度だけ扱う。
  document.addEventListener('click', navigate);
  function restore() {
    syncSelection();
    document.title = originalTitle;
    showScreen(path, resolveScreen(path, new URLSearchParams(location.search)));
    renderLinks(available);
  }
  view.addEventListener('popstate', restore);
  document.addEventListener('ach:workflow', ({ detail }) => changeScreen(detail));
  // 設計は同じフォームを作り替えるため、既存のボタンを確認付きのリンクに置き換える。
  if (path === '/design') {
    const actions = document.getElementById('design-tabs');
    if (actions && local.isConnected) actions.classList.add('outside-route');
  }
  showScreen(path, resolveScreen(path, new URLSearchParams(location.search)));
  renderLinks(available);
  api('/api/pages').then(renderLinks, () => {
    nav.append('機能一覧を取得できません。');
  });
  let revision = 0;
  let switching = false;

  function reloadProject() {
    // 別案件の同名タスクに引き継がない。認証用フラグメントと工程は維持する。
    if ([chat, '/testing', '/tasks', '/review', '/inspection'].includes(path)) {
      const url = new URL(location.href);
      url.pathname = path;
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
      const overview = document.getElementById('overview');
      if (overview) {
        const active = data.projects.find((item) => item.id === data.activeProjectId);
        overview.textContent = active
          ? '作業中　' + active.name + '　／　登録案件 ' + data.projects.length + ' 件'
          : '案件管理からプロジェクトを登録・選択してください。';
      }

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
      (edited() ||
        ['/projects', '/tasks'].includes(location.pathname) ||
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
