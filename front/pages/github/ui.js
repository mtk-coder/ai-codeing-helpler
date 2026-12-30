import { api } from '/static/api/client.js';

const el = (id) => document.getElementById(id);
const channel = new BroadcastChannel('github-session');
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

function clear() {
  selected = null;
  page = 1;
  query = el('query').value = '';
  el('workspace').hidden = true;
  el('results').replaceChildren();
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
    data.slug
      ? link('apps/' + data.slug + '/installations/new', 'GitHub App をインストール')
      : '独自 App の管理者から案内されたインストール先を開きます。',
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
  section.append(node('h2', title + '　' + rows.length + ' 件'));
  if (pulls) {
    section.append(
      node(
        'p',
        'ドラフト ' +
          rows.filter((r) => r.draft).length +
          ' 件 ・ レビュー待ち ' +
          rows.filter((r) => r.review).length +
          ' 件',
      ),
    );
    section.append(itemList(name, rows, true));
  } else issueViews(section, name, rows);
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
    if (r.draft) li.append(' ドラフト');
    if (r.review) li.append(' レビュー待ち');
    if (pulls) li.append(' ・ 最新レビュー ' + r.latestReview);
    ul.append(li);
  }
  return ul;
}

function issueViews(section, name, issues) {
  const content = node('div');
  const list = button('一覧', () => render(false));
  const board = button('ボード', () => render(true));
  const controls = row(list, board);
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Issue の表示形式');
  section.append(controls, content);

  function render(isBoard) {
    list.setAttribute('aria-pressed', String(!isBoard));
    board.setAttribute('aria-pressed', String(isBoard));
    section.classList.toggle('board-view', isBoard);
    if (!isBoard) {
      content.replaceChildren(itemList(name, issues));
      return;
    }
    const columns = node('div');
    columns.className = 'issue-board';
    for (const [status, label] of [
      [false, '担当者なし'],
      [true, '担当者あり'],
      [null, '割り当て不明'],
    ]) {
      const matches = issues.filter((issue) => (issue.assigned ?? null) === status);
      if (status === null && !matches.length) continue;
      const column = node('div');
      column.append(node('h3', label + '　' + matches.length + ' 件'), itemList(name, matches));
      columns.append(column);
    }
    content.replaceChildren(node('p', '担当者の割り当て別（作業の進捗は含みません）'), columns);
  }
  render(false);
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
  local.append(node('h2', 'ローカル案件'));
  if (!d.projects.length) local.append('一致する Git リモートがありません。');
  for (const p of d.projects) {
    local.append(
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
  if (action === 'list') el('results').replaceChildren();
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
      el('results').replaceChildren();
    }
    if (data.list) results(data.list);
    if (data.detail) show(data.detail);
    if (data.login && action === 'poll' && !data.error) search(1);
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
  for (const b of document.querySelectorAll('[data-repo]'))
    b.setAttribute('aria-pressed', String(Number(b.dataset.repo) === id));
  request('detail', { id });
}
el('login').onclick = () => request('login');
el('cancel').onclick = () => request('cancel');
el('logout').onclick = () => request('logout');
el('refresh').onclick = () => (selected ? select(selected) : search(page));
el('search').onsubmit = (event) => {
  event.preventDefault();
  query = el('query').value;
  search(1);
};
channel.onmessage = sync;
window.addEventListener('pageshow', (event) => {
  if (event.persisted) sync();
});
sync();
