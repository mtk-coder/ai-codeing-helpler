import { el } from '/static/utils/dom.js';

const first = 20;
let serial = 0;

const among = (names) =>
  names.slice(0, 3).join('、') + (names.length > 3 ? ' ほか ' + (names.length - 3) + ' 本' : '');

// 親子は推定のため、決められない理由と根拠を、開いた欄に必ず示す。
function describe(node, root) {
  const { reason, same, either, unclear, into, total, assumed } = node;
  if (reason === 'empty') return ['コミットはまだありません。'];
  const lines = [];
  if (reason === 'trunk') {
    lines.push('ツリーの起点にしたブランチです。このブランチの履歴を新しい順に表示します。');
    if (assumed)
      lines.push(
        (assumed.head
          ? '既定のブランチ ' + assumed.head + ' が見つからないため、'
          : '既定のブランチの記録がないため、') + '名前から選びました。',
      );
  } else if (reason === 'range')
    lines.push(
      '分岐元は決められません。取得した履歴が途中までで、分岐した位置を確かめられないためです。' +
        (total
          ? '取得できた履歴を新しい順に表示します。ほかのブランチのコミットを含む場合があります。'
          : ''),
    );
  else if (reason === 'unrelated')
    lines.push(
      into
        ? '分岐元はありません。別の履歴として始まったブランチです。'
        : '分岐元はありません。' + root + ' と共通の履歴がないブランチです。',
    );
  else if (reason === 'no-trunk')
    lines.push(
      '分岐元は決められません。起点にする既定のブランチが見つからないためです。このブランチの履歴を表示します。',
    );
  else
    lines.push(
      total ? '分かれた後のコミット（履歴からの推定）' : '分かれた後のコミットはありません。',
    );
  if (either.length)
    lines.push(
      among(either) + ' のいずれかから分かれていますが、同じコミットを指すため決められません。',
    );
  if (same.length) lines.push(among(same) + ' と同じコミットを指しています。');
  if (into && !same.includes(into))
    lines.push('先端は ' + into + ' の履歴に含まれています（取り込み済み）。');
  if (unclear.length)
    lines.push(among(unclear) + ' と途中まで同じ履歴です。どちらが分岐元かは決められません。');
  if (node.merges) lines.push('マージで取り込んだ側のコミットは省いています。');
  return lines;
}

function commitList({ commits, total, cut }) {
  const list = el('ul', undefined, 'branch-commits');
  list.setAttribute('role', 'list');
  const rest = el('p', undefined, 'hint');
  const more = Object.assign(el('button', undefined, 'branch-more'), { type: 'button' });
  function add(rows) {
    for (const { sha, subject, date } of rows) {
      const row = el('li');
      // 件名の双方向制御文字で、後ろの日時の並びを崩さないよう bdi で区切る。
      row.append(el('code', sha.slice(0, 7)), ' ', el('bdi', subject || '（件名なし）'));
      if (date) {
        const time = el(
          'time',
          new Date(date).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }),
        );
        time.dateTime = date;
        row.append(' ', time);
      }
      row.title = sha;
      list.append(row);
    }
  }
  function finish() {
    more.remove();
    rest.textContent =
      total > commits.length
        ? '新しい順に ' +
          commits.length +
          ' 件まで表示しています。ほかに ' +
          (total - commits.length) +
          ' 件以上あります。'
        : cut
          ? 'これより古い履歴は取得していません。'
          : '';
    rest.hidden = !rest.textContent;
  }
  add(commits.slice(0, first));
  more.textContent = '続きの ' + (commits.length - first) + ' 件を表示';
  more.onclick = () => {
    const next = list.children.length;
    add(commits.slice(first));
    finish();
    // 押したボタンがなくなるため、続きの先頭に移る。
    list.children[next].tabIndex = -1;
    list.children[next].focus();
  };
  if (commits.length <= first) finish();
  else rest.hidden = true;
  return [list, more, rest].filter((n) => n !== more || commits.length > first);
}

// nodes はサーバーが推定した親子。opened は再読込の後も開いた状態を保つための集合。
export function treeView(nodes, { label, current, opened, extra }) {
  const ids = new Set(nodes.map((n) => n.id));
  const children = new Map();
  for (const node of nodes) {
    const parent = ids.has(node.parent) ? node.parent : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(node);
  }
  const top = nodes.find((n) => n.reason === 'trunk');
  function branch(node, guides, last) {
    const item = el('li');
    const nested = children.get(node.id) ?? [];
    // 罫線は見た目だけ。階層は入れ子のリスト、現在のブランチは aria-current で伝える。
    function prefix(row, own) {
      const cells = el('span', undefined, 'branch-rail');
      cells.setAttribute('aria-hidden', 'true');
      for (const on of guides) cells.append(el('span', on ? '│' : '', on ? 'through bar' : ''));
      if (last !== null)
        cells.append(
          el(
            'span',
            own ? (last ? '└─' : '├─') : last ? '' : '│',
            last ? '' : own ? 'through' : 'through bar',
          ),
        );
      if (!own && nested.length) cells.append(el('span', '│', 'through bar'));
      row.append(cells);
    }
    const row = el('div', undefined, 'branch-row');
    prefix(row, true);
    const toggle = Object.assign(el('button', undefined, 'branch-name'), { type: 'button' });
    if (node.id === current) {
      const mark = el('span', '* ');
      mark.setAttribute('aria-hidden', 'true');
      toggle.append(mark);
      toggle.setAttribute('aria-current', 'true');
    }
    toggle.append(node.name);
    row.append(toggle);
    const detail = el('div', undefined, 'branch-row');
    detail.id = 'branch-detail-' + ++serial;
    toggle.setAttribute('aria-controls', detail.id);
    let filled = false;
    function show(open) {
      if (open && !filled) {
        filled = true;
        prefix(detail, false);
        const body = el('div', undefined, 'branch-detail');
        for (const line of describe(node, top?.name)) body.append(el('p', line, 'hint'));
        extra?.(body, node);
        if (node.commits.length) body.append(...commitList(node));
        detail.append(body);
      }
      detail.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
    }
    toggle.onclick = () => {
      const open = detail.hidden;
      show(open);
      if (open) opened.add(node.id);
      else opened.delete(node.id);
    };
    show(opened.has(node.id));
    item.append(row, detail);
    if (nested.length) item.append(list(nested, last === null ? [] : [...guides, !last]));
    return item;
  }
  function list(rows, guides) {
    const node = el('ul');
    node.setAttribute('role', 'list');
    const order = [...rows].sort(
      (a, b) => (b === top) - (a === top) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
    for (const [i, row] of order.entries())
      node.append(branch(row, guides ?? [], guides ? i === order.length - 1 : null));
    return node;
  }
  const tree = list(children.get(null) ?? [], null);
  tree.className = 'branch-tree';
  tree.setAttribute('aria-label', label);
  return tree;
}
