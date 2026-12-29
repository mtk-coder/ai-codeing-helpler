import { api } from '/static/api/client.js';
import { el } from '/static/utils/dom.js';

const byId = (id) => document.getElementById(id);
const table = byId('table');
const target = byId('target');
const workspace = byId('workspace');
const blocks = byId('blocks');
const message = byId('message');
const endpoint = '/api/security';
let state;
let busy = false;

function option(id, title) {
  const node = el('option', title);
  node.value = id;
  return node;
}

function selected() {
  return state.tables.find((row) => row.id === table.value);
}

function selection() {
  return Array.from(byId('checks').querySelectorAll(':checked'), (input) => input.value);
}

function availability() {
  const row = selected();
  const items = selection();
  const dirty =
    row &&
    (row.name !== byId('name').value.trim() ||
      items.length !== row.items.length ||
      items.some((item) => !row.items.includes(item)));
  const reason = !row
    ? '観点表を作成するか、登録済みの表を選択してください。'
    : dirty
      ? '表の変更を保存してから検査してください。'
      : !target.value
        ? '対象の変更案を選択してください。'
        : '';
  byId('condition').textContent = reason;
  byId('inspect').disabled = !!reason;
  byId('save').disabled = !items.length || !byId('name').value.trim() || (!!row && !dirty);
}

function edit() {
  const row = selected();
  byId('name').value = row?.name ?? '';
  byId('save').textContent = row ? '変更を保存' : '作成';
  byId('remove').disabled = !row;
  byId('checks').replaceChildren();
  for (const [id, text] of Object.entries(state.checks)) {
    const label = el('label', text);
    const input = el('input');
    input.type = 'checkbox';
    input.value = id;
    input.checked = row?.items.includes(id) ?? false;
    label.prepend(input);
    byId('checks').append(label);
  }
  availability();
}

function numberBlocks() {
  Array.from(blocks.children).forEach((block, i) => {
    block.querySelector('legend').textContent = 'ブロック ' + (i + 1);
    block.querySelector('button').disabled = blocks.children.length === 1;
  });
  byId('add').disabled = blocks.children.length >= 1000;
}

function addBlock() {
  const block = byId('block').content.firstElementChild.cloneNode(true);
  block.querySelector('button').onclick = () => {
    block.remove();
    numberBlocks();
    byId('add').focus();
  };
  blocks.append(block);
  numberBlocks();
  return block;
}

function resetBlocks() {
  blocks.replaceChildren();
  addBlock();
}

function showTarget() {
  byId('identity').textContent =
    target.value ||
    (target.options.length === 1 ? '検査できる変更案がありません。変更案を登録してください。' : '');
  availability();
}

function historyEntry(result, open) {
  const entry = el('details');
  entry.open = open;
  const status = result.needsRecheck ? '要再確認' : '再確認不要';
  const summary = el(
    'summary',
    status +
      ' ｜ 候補 ' +
      result.findings.length +
      ' 件 ｜ ' +
      result.table.name +
      ' ｜ ' +
      new Date(result.checkedAt).toLocaleString('ja-JP'),
    result.needsRecheck ? 'stale' : 'current',
  );
  entry.append(
    summary,
    el('p', '変更案 ' + result.changeId + ' ／ 仕様 ' + (result.specIds.join('、') || 'なし')),
    el('p', '記録 ' + result.id + ' ／ 観点表 ' + result.table.id),
    el(
      'p',
      '検査時の項目：' + result.table.items.map((key) => state.checks[key] ?? key).join('、'),
    ),
  );
  const list = el('ol');
  for (const finding of result.findings) {
    const item = el('li');
    item.append(
      el('strong', finding.path + '（' + finding.line + ' 行目）'),
      el('p', state.checks[finding.item] ?? finding.item),
      el('div', finding.reason),
    );
    list.append(item);
  }
  entry.append(list);
  return entry;
}

function clear() {
  workspace.hidden = workspace.disabled = true;
  state = undefined;
  byId('project').textContent = byId('identity').textContent = byId('name').value = '';
  for (const node of [table, target, blocks, byId('results'), byId('checks')])
    node.replaceChildren();
}

async function refresh(body) {
  if (busy) return;
  busy = workspace.disabled = true;
  byId('retry').hidden = byId('choose').hidden = true;
  message.textContent = body ? '処理中…' : '読み込み中…';
  const previous = state?.projectId;
  const changeId = target.value;
  try {
    let tableId = table.value;
    if (body) {
      const pending = api(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, projectId: previous }),
      });
      if (body.action === 'inspect') resetBlocks();
      const result = await pending;
      if (body.action === 'create') tableId = result.id;
    }
    const { projects, activeProjectId } = await api('/api/projects');
    const project = projects.find((row) => row.id === activeProjectId);
    if (!project) {
      clear();
      byId('choose').hidden = false;
      message.textContent = 'プロジェクトが選択されていません。';
      return;
    }
    const data = await api(endpoint);
    if (data.projectId !== project.id || (previous && previous !== project.id)) throw new Error();
    state = data;
    byId('project').textContent = project.name + ' ／ ' + project.id;
    table.replaceChildren(option('', '＋ 新しい観点表'));
    for (const row of data.tables) table.append(option(row.id, row.name + ' ／ ' + row.id));
    table.value = data.tables.some((row) => row.id === tableId) ? tableId : '';
    edit();
    target.replaceChildren(option('', '変更案を選択'));
    for (const row of project.records) {
      if (row.id.startsWith('CHANGE-') && [undefined, 'proposed', 'applied'].includes(row.status))
        target.append(option(row.id, row.title + ' ／ ' + row.id));
    }
    target.value = changeId;
    if (!target.value) {
      target.value = '';
      resetBlocks();
    }
    showTarget();
    const results = byId('results');
    results.replaceChildren();
    for (const [i, result] of data.results.slice().reverse().entries())
      results.append(historyEntry(result, i === 0));
    if (!data.results.length) results.append(el('p', '検査履歴はありません。'));
    workspace.hidden = workspace.disabled = false;
    message.textContent = !body
      ? ''
      : body.action === 'inspect'
        ? '検査しました。'
        : body.action === 'delete'
          ? '観点表を削除しました。'
          : '観点表を保存しました。';
    if (body) byId(body.action === 'inspect' ? 'history' : 'message').focus();
  } catch {
    clear();
    message.textContent = body
      ? '処理結果を確認できません。再読み込み後、プロジェクトと保存内容を確認してください。'
      : '読み込めません。起動時の接続先と選択中のプロジェクトを確認してください。';
    byId('retry').hidden = false;
    message.focus();
  } finally {
    busy = false;
  }
}

table.onchange = edit;
target.onchange = () => {
  resetBlocks();
  showTarget();
};
byId('editor').oninput = availability;
byId('add').onclick = () => addBlock().querySelector('input').focus();
byId('retry').onclick = () => refresh();
byId('editor').onsubmit = (event) => {
  event.preventDefault();
  if (byId('save').disabled) return;
  refresh({
    action: table.value ? 'update' : 'create',
    tableId: table.value,
    name: byId('name').value.trim(),
    items: selection(),
  });
};
byId('remove').onclick = () => {
  if (selected() && confirm('選択した観点表を削除しますか？ 検査履歴は残ります。'))
    refresh({ action: 'delete', tableId: table.value });
};
byId('inspection').onsubmit = (event) => event.preventDefault();
byId('inspect').onclick = () => {
  if (byId('inspect').disabled || busy || !byId('inspection').reportValidity()) return;
  const input = Array.from(blocks.children, (block) => ({
    path: block.querySelector('.path').value,
    startLine: block.querySelector('.line').valueAsNumber,
    code: block.querySelector('textarea').value,
  }));
  if (
    input.some(
      ({ path, code }) =>
        !code.trim() ||
        !/^[\p{L}\p{N}_./ -]+$/u.test(path) ||
        path.split('/').some((part) => !part.trim() || part === '.' || part === '..'),
    )
  ) {
    message.textContent =
      '相対パスとコードを確認してください。パスには文字・数字・空白・_ . / - が使えます。';
    message.focus();
    return;
  }
  if (new Blob(input.map((block) => block.code)).size > 512 * 1024) {
    message.textContent = 'コードの合計を 512 KiB 以下にしてください。';
    message.focus();
    return;
  }
  refresh({ action: 'inspect', tableId: table.value, changeId: target.value, blocks: input });
};
window.addEventListener('pagehide', clear);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});
refresh();
