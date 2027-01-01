import { api } from '/static/api/client.js';
import { bindFold, createFold } from '/static/shared/fold.js';
import { statusBadge, tabListTitle, tabOf, taskStatuses, taskTabBar } from '/static/shared/task-status.js';

const el = (id) => document.getElementById(id);
const channel = new BroadcastChannel('github-session');
bindFold(el('results-fold'), 'github-repositories');
let version,
  serial = 0,
  poll,
  expiry,
  selected,
  page = 1,
  query = '';
function node(tag, text) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  return item;
}
function link(path, text) {
  const a = node('a', text + ' ↗');
  a.href = 'https://github.com/' + path;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
function button(text, click) {
  const b = node('button', text);
  b.onclick = click;
  return b;
}
function row(...children) {
  const div = node('div');
  div.className = 'actions';
  div.append(...children);
  return div;
}
function time(value) {
  return value ? new Date(value).toLocaleString('ja-JP') : '未取得';
}

function clearResults() {
  el('results').replaceChildren();
  el('results-fold').hidden = true;
  el('results-note').textContent = '';
}
function clear() {
  selected = null;
  page = 1;
  query = el('query').value = '';
  el('workspace').hidden = true;
  clearResults();
  el('detail').replaceChildren();
  el('code').textContent = el('account').textContent = '';
  for (const id of ['device', 'login', 'logout']) el(id).hidden = true;
  clearTimeout(poll);
  clearTimeout(expiry);
}

function account(data) {
  const changed = version !== data.version;
  if (changed) clear();
  version = data.version;
  el('account').textContent = data.login
    ? '接続中　@' + data.login
    : data.code
      ? '承認待ち'
      : data.configured
        ? '未接続'
        : 'GitHub App 未設定';
  el('missing').hidden = data.configured;
  el('setup').hidden = !data.configured;
  if (changed) el('setup').open = !data.login;
  el('install').replaceChildren(
    ...(data.slug
      ? [link('apps/' + data.slug + '/installations/new', 'GitHub App をインストール'), '（AI Coding Helper by mtk-coder）']
      : ['独自 App の管理者から案内されたインストール先を開きます。']),
  );
  el('login').hidden = !data.configured || !!data.login || !!data.code;
  el('logout').hidden = el('workspace').hidden = !data.login;
  el('device').hidden = !data.code;
  el('code').textContent = data.code || '';
  clearTimeout(poll);
  clearTimeout(expiry);
  if (data.code) poll = setTimeout(() => request('poll'), Math.max(500, data.wait));
  if (data.until) expiry = setTimeout(sync, Math.max(0, data.until - Date.now()));
  return changed;
}

function results(list) {
  page = list.page;
  const target = el('results');
  target.replaceChildren();
  el('results-fold').hidden = false;
  el('results-count').textContent = list.rows.length + '件';
  if (!list.rows.length)
    target.append(
      '0 件。検索条件・App の対象リポジトリ・組織の承認待ちを確認し、承認後に再検索してください。',
    );
  for (const repo of list.rows) {
    const b = button(repo.name, () => select(repo.id));
    b.dataset.repo = repo.id;
    b.append(node('small', '更新 ' + time(repo.updated)));
    target.append(b);
  }
  const prev = button('前へ', () => search(page - 1));
  const next = button('次へ', () => search(page + 1));
  prev.disabled = page === 1;
  next.disabled = !list.next;
  target.append(row(prev, page + ' ページ', next));
}

function items(name, group, pulls) {
  const section = node('section');
  const title = pulls ? '未解決 PR' : '未解決 Issue';
  if (group.error) {
    section.append(node('h2', title), group.error);
    return section;
  }
  const rows = group.rows;
  if (pulls) {
    const fold = createFold('github-pulls', title, { heading: 'h2' });
    fold.count.textContent = rows.length + ' 件';
    fold.note.textContent =
      'ドラフト ' +
      rows.filter((r) => r.draft).length +
      ' 件 ・ レビュー待ち ' +
      rows.filter((r) => r.review).length +
      ' 件';
    fold.element.append(itemList(name, rows, true));
    section.append(fold.element);
  } else {
    section.append(node('h2', title + '　' + rows.length + ' 件'));
    issueViews(section, name, rows, group.board);
  }
  return section;
}

function itemList(name, rows, pulls = false) {
  if (!rows.length && !pulls) return node('p', '該当する Issue はありません。');
  const ul = node('ul');
  for (const r of rows) {
    const li = node('li');
    li.append(
      link(name + (pulls ? '/pull/' : '/issues/') + r.number, '#' + r.number + ' ' + r.title),
    );
    if (r.localStatus)
      li.append(' ', statusBadge(r.localStatus, 'ローカル・' + labels[r.localStatus]));
    if (r.draft) li.append(' ドラフト');
    if (r.review) li.append(' レビュー待ち');
    if (pulls) li.append(' ・ 最新レビュー ' + r.latestReview);
    ul.append(li);
  }
  return ul;
}

// Issue のローカル進捗に承認待ちはない。
const { pending, in_progress, done } = taskStatuses;
const labels = { pending, in_progress, done };
const issueTabs = { active: pending + '・' + in_progress, done };

function issueViews(section, name, issues, local) {
  const content = node('div');
  const message = node('p');
  message.setAttribute('role', 'status');
  const list = button('一覧', () => render(list));
  const board = button('ボード', () => render(board));
  board.title = '担当者別';
  const progress = button('進捗別', () => render(progress));
  const controls = row(list, board, progress);
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Issue の表示形式');
  section.append(controls);
  if (local) {
    section.append(
      node(
        'small',
        'ローカル進捗（' + local.projectName + '）・GitHub と既存タスクは変更しません。',
      ),
    );
    for (const issue of issues)
      issue.localStatus = local.progress[issue.number]?.status ?? 'pending';
  }
  section.append(message);
  let tab = 'active';
  const bar = node('div');
  let tabs;
  if (local) {
    content.id = 'issue-panel';
    bar.setAttribute('aria-label', 'ローカル進捗');
    tabs = taskTabBar(bar, content, selectTab, issueTabs);
    section.append(bar);
    for (const [key, target] of tabs.buttons) acceptDrop(target, key === 'done' ? 'done' : 'in_progress');
  }
  section.append(content);
  let view,
    saving = false,
    dragged,
    moved,
    target;

  function selectTab(next) {
    tab = next;
    render(view);
  }
  // 別のタブの列は画面にないため、タブ自体にもドロップできるようにする。
  function acceptDrop(column, status) {
    column.ondragover = (event) => {
      if (!dragged || dragged.localStatus === status) return;
      // 同じタブの中では列に落とす。タブへのドロップで未着手を作業中に変えない。
      if (column.dataset.tab && tabOf(dragged.localStatus) === column.dataset.tab) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      highlight(column);
    };
    column.ondragleave = (event) => {
      if (target === column && !column.contains(event.relatedTarget)) highlight();
    };
    column.ondrop = (event) => {
      event.preventDefault();
      if (target === column) move(dragged, status);
      cancel();
    };
  }
  function highlight(column) {
    target?.classList.remove('drop-target');
    target = column;
    target?.classList.add('drop-target');
  }
  function cancel() {
    highlight();
    dragged = undefined;
  }
  async function move(issue, status) {
    if (saving || !issue || status === issue.localStatus) return;
    const { number, localStatus } = issue;
    saving = true;
    message.textContent = '#' + number + ' 保存中…';
    section.setAttribute('aria-busy', 'true');
    try {
      const data = await api('/api/github', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'progress',
          version,
          boardId: local.boardId,
          number,
          status,
          revision: local.progress[number]?.revision ?? null,
        }),
      });
      if (!section.isConnected) return;
      if (data.stale || data.version !== version) return sync();
      if (!data.progress) {
        message.textContent = '保存できません。' + (data.error || '更新して確認してください。');
        return;
      }
      local.progress[number] = data.progress;
      issue.localStatus = status;
      moved = number;
      message.textContent =
        '#' + number + ' を移動しました。' + labels[localStatus] + ' → ' + labels[status] +
        (tabOf(localStatus) === tabOf(status)
          ? ''
          : '。「' + issueTabs[tabOf(status)] + '」タブに表示します。');
      const restore =
        content.contains(document.activeElement) || document.activeElement === document.body;
      render(view);
      if (restore && view === progress)
        (
          content.querySelector('[data-number="' + number + '"] select') ?? tabs.buttons.get(tab)
        ).focus();
    } catch {
      message.textContent = '保存結果を確認できません。更新して確認してください。';
    } finally {
      saving = false;
      section.removeAttribute('aria-busy');
    }
  }

  function cards(rows) {
    const ul = node('ul');
    for (const issue of rows) {
      const card = node('li');
      card.dataset.number = issue.number;
      card.dataset.taskStatus = issue.localStatus;
      card.draggable = true;
      const a = link(name + '/issues/' + issue.number, '#' + issue.number + ' ' + issue.title);
      a.draggable = false;
      const select = node('select');
      select.setAttribute('aria-label', '#' + issue.number + ' のローカル進捗');
      for (const [value, label] of Object.entries(labels)) {
        const option = node('option', label);
        option.value = value;
        select.append(option);
      }
      select.value = issue.localStatus;
      select.onchange = () => {
        const value = select.value;
        select.value = issue.localStatus;
        move(issue, value);
      };
      card.ondragstart = (event) => {
        if (saving) return event.preventDefault();
        dragged = issue;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', '#' + issue.number);
      };
      card.ondragend = cancel;
      card.append(a, select);
      ul.append(card);
    }
    return ul;
  }

  function render(mode) {
    cancel();
    view = mode;
    for (const b of [list, board, progress]) b.setAttribute('aria-pressed', String(mode === b));
    section.classList.toggle('board-view', mode !== list);
    const shown = local ? issues.filter((issue) => tabOf(issue.localStatus) === tab) : issues;
    tabs?.update(tab, {
      active: issues.filter((issue) => tabOf(issue.localStatus) === 'active').length,
      done: issues.filter((issue) => issue.localStatus === 'done').length,
    });
    if (mode === list) {
      // タブの直下では、名前と件数を繰り返さない。
      const fold = createFold(
        'github-issues' + (local ? '-' + tab : ''),
        local ? tabListTitle(issueTabs[tab]) : 'Issue の一覧',
      );
      if (!local) fold.count.textContent = shown.length + '件';
      fold.element.append(itemList(name, shown));
      return content.replaceChildren(fold.element);
    }
    const byProgress = mode === progress;
    if (byProgress && !local) return content.replaceChildren('作業案件を選択してください。');
    const columns = node('div');
    columns.className = 'issue-board';
    const groups = byProgress
      ? Object.entries(labels).filter(([key]) => tabOf(key) === tab)
      : [
          [false, '担当者なし'],
          [true, '担当者あり'],
          [null, '割り当て不明'],
        ];
    // 列が1つだけのタブでは、列の名前と件数がタブと同じになる。
    const sole = groups.length === 1;
    for (const [status, label] of groups) {
      const matches = shown.filter(
        (issue) => (byProgress ? issue.localStatus : (issue.assigned ?? null)) === status,
      );
      if (status === null && !matches.length) continue;
      const column = node('div');
      const fold = createFold(
        byProgress ? 'issues-' + status : 'issues-assigned-' + status,
        sole ? tabListTitle(label) : byProgress ? statusBadge(status) : label,
      );
      if (!sole) fold.count.textContent = matches.length + '件';
      // 動かしたカードを、閉じた列の中に見失わせない。
      if (matches.some((issue) => issue.number === moved)) fold.element.open = true;
      column.append(fold.element);
      if (byProgress) {
        column.dataset.status = column.dataset.taskStatus = status;
        fold.element.append(matches.length ? cards(matches) : node('p', 'ここにドロップ'));
        acceptDrop(column, status);
      } else fold.element.append(itemList(name, matches));
      columns.append(column);
    }
    moved = undefined;
    content.replaceChildren(
      node(
        'p',
        byProgress
          ? 'カードを列やタブにドラッグ、またはカード内で進捗を選択。Esc でドラッグを中止。'
          : '担当者の割り当て別',
      ),
      columns,
    );
  }
  render(list);
}

function show(d) {
  const summary = node('section');
  const heading = node('h2');
  heading.append(link(d.name, d.name));
  const ci = node('p', '最新 Actions（' + (d.branch || '既定ブランチ不明') + '）　');
  ci.append(
    d.ci.id
      ? link(d.name + '/actions/runs/' + d.ci.id, d.ci.name + ' ・ ' + d.ci.result)
      : d.ci.error || d.ci.result,
  );
  summary.append(
    heading,
    node('small', '更新 ' + time(d.updated) + '　最終取得 ' + time(d.fetched)),
    ci,
  );
  const cols = node('div');
  cols.className = 'columns';
  cols.append(items(d.name, d.issues, false), items(d.name, d.pulls, true));
  const local = node('section');
  const projects = createFold('github-projects', 'ローカル案件', { heading: 'h2' });
  const unlinked = d.projects.filter((p) => !p.linked).length;
  projects.count.textContent = d.projects.length + '件';
  projects.note.textContent = unlinked ? '未紐付け ' + unlinked + '件' : '';
  local.append(projects.element);
  if (!d.projects.length) projects.element.append('一致する Git リモートがありません。');
  for (const p of d.projects) {
    projects.element.append(
      row(
        p.name,
        p.linked
          ? '完了 ' + p.done + ' / ' + p.total + ' 件'
          : button('紐付ける', () => {
              if (
                confirm(
                  p.name + ' を ' + d.name + ' に紐付けますか？ 既存の紐付けは置き換わります。',
                )
              )
                request('link', { id: d.id, projectId: p.id, confirmed: true });
            }),
      ),
    );
  }
  el('detail').replaceChildren(summary, cols, local);
  summary.scrollIntoView({ block: 'nearest' });
}

async function request(action, fields = {}) {
  const n = ++serial;
  const auth = ['login', 'cancel', 'logout', 'poll'].includes(action);
  if (auth && action !== 'poll') clear();
  if (action === 'list') clearResults();
  if (action !== 'poll') el('detail').replaceChildren();
  el('notice').textContent = '確認中…';
  try {
    const data = await api(
      '/api/github',
      action
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, version, ...fields }),
          }
        : {},
    );
    if (n !== serial) return;
    if (data.stale) return sync();
    if (account(data) && (auth || (action && data.error))) channel.postMessage('changed');
    el('notice').textContent =
      data.error ||
      (data.login && document.body.dataset.view === 'connect'
        ? '「リポジトリ検索」を開き、検索で許可済みリポジトリを取得してください。'
        : data.login && !data.detail && !data.list
          ? '検索で許可済みリポジトリを取得できます。'
          : '');
    if (data.error) {
      selected = null;
      clearResults();
    }
    if (data.list) results(data.list);
    if (data.automatic) {
      selected = data.detail.id;
      el('notice').textContent = '作業案件に紐付けたリポジトリを選択しました。';
      el('results').querySelector('[data-repo]')?.setAttribute('aria-pressed', 'true');
    } else if (data.candidates) {
      el('notice').textContent = '案件の候補を確認して選択してください。検索で許可一覧を表示できます。';
    }
    if (data.detail) show(data.detail);
    if (data.login && !data.error && (!action || action === 'poll') &&
        new URLSearchParams(location.search).get('view') === 'repositories') request('suggest');
    else if (data.login && action === 'poll' && !data.error && document.body.dataset.view !== 'connect') search(1);
  } catch {
    if (n !== serial) return;
    clear();
    el('notice').textContent = '接続できません。サーバーの URL から開き直してください。';
  }
}
function sync() {
  clear();
  request();
}
function search(number) {
  selected = null;
  return request('list', { page: number, query });
}
function select(id) {
  selected = id;
  for (const b of document.querySelectorAll('[data-repo]')) {
    const chosen = Number(b.dataset.repo) === id;
    b.setAttribute('aria-pressed', String(chosen));
    if (chosen) el('results-note').textContent = '選択中 ' + b.firstChild.textContent;
  }
  request('detail', { id });
}
el('login').onclick = () => request('login');
el('cancel').onclick = () => request('cancel');
el('logout').onclick = () => request('logout');
el('refresh').onclick = () => (selected ? select(selected) : search(page));
el('search').onsubmit = (event) => {
  event.preventDefault();
  query = el('query').value;
  el('results-fold').open = true;
  search(1);
};
// 共通ナビは同じ画面内の切替で HTML を再読込しない。
new MutationObserver(() => {
  if (document.body.dataset.view === 'repositories' && !el('workspace').hidden && !selected)
    request('suggest');
}).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
channel.onmessage = sync;
window.addEventListener('pageshow', (event) => {
  if (event.persisted) sync();
});
sync();
