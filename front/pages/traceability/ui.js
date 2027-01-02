import { api } from '/static/api/client.js';
import { bindFold, createFold, entryFolds } from '/static/shared/fold.js';
import { el } from '/static/utils/dom.js';
const $ = (id) => document.getElementById(id);
const nav = $('app-nav').dataset;
let url = new URL(location.href);
const dialog = $('detail');
const table = $('rows').closest('table');
bindFold($('table-fold'), 'trace-table');
const entryFold = entryFolds();
let data,
  generation = 0,
  focus;
const recheck = {
  要再確認: '設計書を確認した後に、この要件の仕様書の本文が変わりました。',
  版の記録なし: 'どの版の仕様書で確認したか記録がありません。',
};
function button(text, action, label) {
  const b = el('button', text);
  b.onclick = action;
  if (label) b.setAttribute('aria-label', label);
  return b;
}
function option(value, title) {
  return Object.assign(el('option', title), { value });
}
function render() {
  const filter = $('filter').value;
  const term = $('search').value.trim().toLowerCase();
  const matched = new Set(
    data.targets
      .filter((t) => term && [t.title, t.id, t.evidence].join(' ').toLowerCase().includes(term))
      .map((t) => t.column + ':' + t.id),
  );
  const rows = data.rows
    .filter(
      (r) =>
        !term ||
        [r.id, r.title, r.content].join(' ').toLowerCase().includes(term) ||
        Object.entries(r.cells).some(([k, c]) => c.items.some((i) => matched.has(k + ':' + i.id))),
    )
    .filter(
      (r) =>
        !filter ||
        (filter === 'missing'
          ? Object.values(r.cells).some((c) => c.missing)
          : r.cells[filter]?.missing),
    );
  $('notice').textContent =
    rows.length +
    ' / ' +
    data.rows.length +
    ' 要件　' +
    (!data.rows.length
      ? '対象の要件がありません。'
      : !rows.length
        ? '該当する要件はありません。'
        : '件数は自動・手動の対応の合計です。');
  table.hidden = $('table-fold').hidden = !rows.length;
  const gaps = rows.filter((r) => Object.values(r.cells).some((c) => c.missing)).length;
  $('table-count').textContent = rows.length + ' / ' + data.rows.length + '件';
  $('table-note').textContent = gaps ? '不足あり ' + gaps + '件' : '';
  $('head').replaceChildren(
    ...['要件', ...Object.values(data.columns)].map((label) =>
      Object.assign(el('th', label), { scope: 'col' }),
    ),
  );
  $('rows').replaceChildren();
  for (const row of rows) {
    const tr = el('tr');
    const th = Object.assign(el('th'), { scope: 'row' });
    const title = button(row.title, () => openCell(row));
    if (focus?.id === row.id && !focus.key) focus.button = title;
    title.append(el('small', row.id));
    th.append(title);
    tr.append(th);
    for (const [key, label] of Object.entries(data.columns)) {
      const cell = row.cells[key];
      const td = el('td');
      td.dataset.label = label;
      const text = cell.state + ' · ' + cell.items.length;
      const b = button(text, () => openCell(row, key), row.title + ' ' + label + ' ' + text);
      b.dataset.state = cell.state;
      b.classList.toggle('gap', cell.missing);
      td.append(b);
      tr.append(td);
      if (focus?.id === row.id && focus.key === key) focus.button = b;
    }
    $('rows').append(tr);
  }
}
function show(row, key) {
  const proof = $('proof');
  proof.replaceChildren(el('small', row.id));
  $('heading').textContent = row.title + (key ? ' ／ ' + data.columns[key] : '');
  if (!key) proof.append(el('pre', row.content || '本文のない旧記録です。'));
  else {
    const cell = row.cells[key];
    proof.append(el('p', cell.state + ' ・ ' + cell.items.length + '件'));
    for (const gap of cell.gaps) proof.append(el('p', '結果なし　' + gap));
    const candidates = data.targets.filter(
      (t) =>
        t.column === key &&
        (!t.planId || data.plans.some((p) => p.id === t.planId && p.specIds?.includes(row.id))),
    );
    function entry(fold, t, item) {
      const d = el('details');
      const s = el('summary', (item ? item.state + ' ／ ' : '') + t.title);
      const plan = data.plans.find((p) => p.id === t.planId);
      s.append(
        el(
          'small',
          [item?.automatic ? '自動' : '', item?.manual ? '手動' : '', plan?.title, t.id]
            .filter(Boolean)
            .join(' ・ '),
        ),
      );
      d.append(s);
      const reason = recheck[item?.state];
      if (reason && key === 'review') {
        const link = el('a', '確認履歴で確認し直す');
        link.href =
          '/inspection?' +
          new URLSearchParams({ view: 'history', purpose: 'review', inspectionId: t.id }) +
          location.hash;
        d.append(
          el(
            'p',
            t.unreadable
              ? '確認を始めた時の設計資料の記録を読めないため、本文が変わったか確かめられません。'
              : '変更案の確認を始めた後に、関係する設計資料の本文が変わりました。',
          ),
          link,
        );
      } else if (reason) {
        const link = el('a', '設計書を開いて見直す');
        link.href =
          '/design?' +
          new URLSearchParams({ view: 'documents', document: t.id }) +
          location.hash;
        d.append(el('p', reason), link);
      }
      d.append(el('pre', t.evidence || '本文なし'));
      const refs = data.rows.filter((r) => r.cells[key].items.some((i) => i.id === t.id));
      if (refs.length)
        d.append(
          el('small', '対応要件　' + refs.map((r) => r.title + ' (' + r.id + ')').join('、')),
        );
      if (!item || item.manual)
        d.append(
          button(item ? '解除' : '登録', () =>
            load({ column: key, specId: row.id, targetId: t.id, action: item ? 'remove' : 'add' }),
          ),
        );
      fold.element.append(entryFold(d, [row.id, key, t.id].join(' ')));
    }
    const linked = createFold('trace-links', '対応の根拠');
    linked.count.textContent = cell.items.length + '件';
    if (!cell.items.length) linked.element.append(el('p', '対応はありません。'));
    proof.append(linked.element);
    for (const item of cell.items)
      entry(
        linked,
        data.targets.find((t) => t.column === key && t.id === item.id),
        item,
      );
    const rest = candidates.filter((t) => !cell.items.some((i) => i.id === t.id));
    const addable = createFold('trace-candidates', '対応を追加');
    addable.count.textContent = rest.length + '件';
    addable.element.append(
      el(
        'small',
        '資料を開いて登録できます。自動対応は元の資料で管理します。手動対応で他の要件の合格は引き継ぎません。',
      ),
    );
    if (!rest.length) addable.element.append(el('p', '追加できる対象がありません。'));
    for (const t of rest) entry(addable, t);
    proof.append(addable.element);
  }
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  $('heading').focus();
}
async function openCell(row, key) {
  focus = { id: row.id, key };
  await load(null, true);
}
function reset(text) {
  if (dialog.open) dialog.close();
  $('rows').replaceChildren();
  $('proof').replaceChildren();
  $('notice').textContent = text;
  table.hidden = $('table-fold').hidden = true;
}
async function load(edit = null, inspect = false) {
  const current = ++generation;
  const old = data;
  const projectId = nav.activeProjectId;
  const planId =
    old || $('plan').options.length > 1 ? $('plan').value : (url.searchParams.get('planId') ?? '');
  if (
    !projectId ||
    url.searchParams.getAll('projectId').length > 1 ||
    url.searchParams.getAll('planId').length > 1 ||
    (url.searchParams.has('projectId') && url.searchParams.get('projectId') !== projectId)
  ) {
    data = null;
    reset('作業中の案件を確認してください。');
    $('plan').replaceChildren(option('', '全計画'));
    return;
  }
  if (!edit && !inspect) {
    data = null;
    reset('読込中…');
  }
  $('proof').inert = true;
  try {
    const query = { projectId, planId };
    if (old && (inspect || edit || old.planId !== planId))
      query.selectionRevision = old.selectionRevision;
    const result = edit
      ? await api('/api/traceability', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...query, ...edit, version: old.version }),
        })
      : await api('/api/traceability?' + new URLSearchParams(query));
    if (current !== generation) return;
    if (
      result.projectId !== projectId ||
      result.planId !== planId ||
      (inspect && old.version !== result.version)
    )
      throw Error('表示内容が変わりました。再読込してください。');
    data = result;
    // 共通ナビが URL を更新している場合があるため、表示中の URL に反映する。
    url = new URL(location.href);
    if (planId) url.searchParams.set('planId', planId);
    else url.searchParams.delete('planId');
    if (url.href !== location.href) {
      const history = document.defaultView.history;
      history.replaceState(history.state, '', url);
    }
    const filter = $('filter').value;
    $('filter').replaceChildren(
      option('', '全要件'),
      option('missing', '不足あり'),
      ...Object.entries(data.columns).map(([k, v]) => option(k, v + 'の不足')),
    );
    $('filter').value = filter;
    $('plan').replaceChildren(
      option('', '全計画'),
      ...data.plans.map((p) => option(p.id, p.title)),
    );
    $('plan').value = planId;
    render();
    if (edit || inspect)
      show(
        data.rows.find((r) => r.id === focus.id),
        focus.key,
      );
  } catch (error) {
    if (current !== generation) return;
    reset(error.message);
    $('plan').replaceChildren(option('', '全計画'));
    data = null;
  } finally {
    if (current === generation) $('proof').inert = false;
  }
}
$('close').onclick = () => dialog.close();
dialog.onclose = () => {
  (focus?.button?.isConnected ? focus.button : $('reload')).focus();
};
$('search').oninput = $('filter').onchange = () => {
  if (!data) return;
  render();
  // 探している要件を、閉じた表の中に隠さない。
  if (!table.hidden) $('table-fold').open = true;
};
$('plan').onchange = $('reload').onclick = () => load();
document.addEventListener('ach:project-state', () => load());
if (nav.projectState === 'ready') load();
