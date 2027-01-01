import { api } from '/static/api/client.js';
import { bindFold, entryFolds } from '/static/shared/fold.js';
import { el } from '/static/utils/dom.js';

const byId = (id) => document.getElementById(id);
const table = byId('table');
const target = byId('target');
const workspace = byId('workspace');
const blocks = byId('blocks');
const message = byId('message');
const endpoint = '/api/security';
const nav = byId('app-nav');
const deleteDialog = byId('delete-dialog');
bindFold(byId('checks-fold'), 'security-checks');
bindFold(byId('results-fold'), 'security-results');
const resultFold = entryFolds();
let state;
let busy = false;
let revision = 0;
let resyncRequested = false;
let suspended = false;
let draft;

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
  byId('checks-count').textContent =
    items.length + ' / ' + Object.keys(state.checks).length + '件を選択';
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
        : !state.changeVersions?.[target.value]
          ? '変更案の版を確認できません。最新の変更案を選択してください。'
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
  // 別のファイルを検査しても指摘は解決しない。解決したと読める言葉を使わない。
  const status = result.needsRecheck ? '要再確認' : '現在の変更案の検査結果';
  const summary = el(
    'summary',
    status +
      ' ｜ 候補 ' +
      result.findings.length +
      ' 件' +
      (result.findings.length ? '（解決は未確認）' : '') +
      ' ｜ ' +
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
  return resultFold(entry, result.id, open);
}

// 照合中は入力欄を DOM から外す。重複する loading 通知でも最初の入力だけを保持する。
function pause() {
  if (state && !busy && !byId('inspect').disabled) {
    const version = state.changeVersions?.[target.value];
    if (version) {
      draft = {
        projectId: state.projectId,
        changeId: target.value,
        version,
        table: selected(),
        blocks: Array.from(blocks.children),
      };
    }
  }
  clear(true);
}

function clear(keepDraft = false) {
  if (deleteDialog.open) deleteDialog.close();
  if (!keepDraft) draft = undefined;
  ++revision;
  busy = false;
  workspace.hidden = workspace.disabled = true;
  byId('retry').hidden = byId('choose').hidden = true;
  state = undefined;
  byId('project').textContent = byId('identity').textContent = byId('name').value = '';
  for (const node of [table, target, blocks, byId('results'), byId('checks')])
    node.replaceChildren();
}

function synchronize() {
  const { projectState, activeProjectId } = nav.dataset;
  if (projectState === 'loading' || projectState === 'ready') pause();
  else clear();
  if (projectState === 'ready' && draft?.projectId !== activeProjectId) draft = undefined;
  if (suspended) return;
  if (nav.dataset.projectState === 'ready') {
    refresh();
  } else {
    message.textContent =
      nav.dataset.projectState === 'error'
        ? '作業対象を確認できません。ページを再読み込みしてください。'
        : '作業対象を確認中…';
  }
}

function mismatch() {
  clear();
  message.textContent =
    '作業対象が一致しません。再同期できない場合はページを再読み込みしてください。';
  byId('retry').hidden = false;
  // ナビが同期的に応答しても、一致を確認するまで再要求しない。
  if (!resyncRequested) {
    resyncRequested = true;
    document.dispatchEvent(new window.Event('ach:project-resync'));
  }
}

function current(version, id) {
  if (version !== revision || suspended) return false;
  if (nav.dataset.projectState !== 'ready') {
    synchronize();
    return false;
  }
  if (nav.dataset.activeProjectId !== id || (state && state.projectId !== id)) {
    mismatch();
    return false;
  }
  return true;
}

async function checkProject(version, id) {
  const { projects, activeProjectId } = await api('/api/projects', { cache: 'no-store' });
  if (!current(version, id)) return;
  if ((activeProjectId ?? '') !== id) {
    mismatch();
    return;
  }
  if (!id) {
    clear();
    resyncRequested = false;
    byId('choose').hidden = false;
    message.textContent = 'プロジェクトが選択されていません。';
    return;
  }
  const project = projects.find((row) => row.id === id);
  if (!project) throw new Error();
  return project;
}

function matchesDraft(data) {
  const row = data.tables.find((item) => item.id === draft.table.id);
  return (
    draft.projectId === data.projectId &&
    data.changeVersions?.[draft.changeId] === draft.version &&
    row?.name === draft.table.name &&
    JSON.stringify(row.items) === JSON.stringify(draft.table.items)
  );
}

async function refresh(body) {
  if (busy || suspended || (body && !state)) return;
  const version = ++revision;
  const id = state?.projectId ?? nav.dataset.activeProjectId;
  if (!current(version, id)) return;
  busy = workspace.disabled = true;
  byId('retry').hidden = byId('choose').hidden = true;
  message.textContent = body ? '処理中…' : '読み込み中…';
  let changeId = target.value;
  try {
    let tableId = table.value;
    if (body?.action === 'inspect') resetBlocks();
    if (!(await checkProject(version, id)) || !current(version, id)) return;
    if (body?.action === 'inspect') {
      const latest = await api(endpoint, { cache: 'no-store' });
      if (!current(version, id)) return;
      if (latest.projectId !== id) return mismatch();
      if (
        !body.expectedChangeVersion ||
        latest.changeVersions?.[body.changeId] !== body.expectedChangeVersion
      ) {
        clear();
        message.textContent =
          '変更案の版が変わったか、確認できません。再読み込みして最新の変更案を確認してください。';
        byId('retry').hidden = false;
        message.focus();
        return;
      }
    }
    if (body) {
      const result = await api(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, projectId: id }),
      });
      if (!current(version, id)) return;
      if (body.action === 'create') tableId = result.id;
    }
    let data = await api(endpoint, { cache: 'no-store' });
    if (!current(version, id)) return;
    if (data.projectId !== id) return mismatch();
    const project = await checkProject(version, id);
    if (!project || !current(version, id)) return;
    // /api/projects には案の版がない。保留されていた最初の応答だけでは復元しない。
    if (draft && matchesDraft(data)) {
      data = await api(endpoint, { cache: 'no-store' });
      if (!current(version, id)) return;
      if (data.projectId !== id) return mismatch();
      if (matchesDraft(data)) {
        tableId = draft.table.id;
        changeId = draft.changeId;
        blocks.replaceChildren(...draft.blocks);
        numberBlocks();
      }
    }
    draft = undefined;
    // 表の保存などで版を再取得した際も、旧版の入力を新版に引き継がない。
    if (state && changeId && state.changeVersions?.[changeId] !== data.changeVersions?.[changeId])
      changeId = '';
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
    // 変更案と観点表の組み合わせごとの最新の結果。結果は古い順に並ぶ。
    const latest = [
      ...new Map(
        data.results.map((row) => [JSON.stringify([row.changeId, row.table.id]), row]),
      ).values(),
    ];
    const stale = latest.filter((row) => row.needsRecheck).length;
    byId('results-count').textContent = data.results.length + '件';
    const found = latest.filter((row) => !row.needsRecheck && row.findings.length).length;
    // 結果には検査したファイルの記録がなく、新しい検査が以前の指摘を確かめたとは限らない。
    const earlier = data.results.filter(
      (row) => !latest.includes(row) && (row.needsRecheck || row.findings.length),
    ).length;
    byId('results-note').textContent = [
      stale && '要再確認 ' + stale + '件',
      found && '最新の検査で指摘の候補あり ' + found + '件',
      earlier && '以前の検査に未確認の指摘か要再確認あり ' + earlier + '件',
    ]
      .filter(Boolean)
      .join('・');
    if (body?.action === 'inspect') byId('results-fold').open = true;
    for (const [i, result] of data.results.slice().reverse().entries())
      results.append(historyEntry(result, i === 0));
    if (!data.results.length) results.append(el('p', '検査履歴はありません。'));
    resyncRequested = false;
    workspace.hidden = workspace.disabled = false;
    message.textContent = !body
      ? ''
      : body.action === 'inspect'
        ? '検査しました。'
        : body.action === 'delete'
          ? '観点表を削除しました。'
          : '観点表を保存しました。';
    if (body) byId(body.action === 'inspect' ? 'history' : 'message').focus();
  } catch (error) {
    if (!current(version, id)) return;
    clear();
    message.textContent =
      body?.action === 'inspect' && error.status === 409
        ? '検査を保存できません。再読み込み後にプロジェクト、観点表の確認項目と変更案を確認して再検査してください。'
        : body
          ? '処理結果を確認できません。再読み込み後、プロジェクトと保存内容を確認してください。'
          : '読み込めません。起動時の接続先と選択中のプロジェクトを確認してください。';
    byId('retry').hidden = false;
    message.focus();
  } finally {
    if (version === revision) busy = false;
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
  if (selected()) deleteDialog.showModal();
};
byId('cancel-delete').onclick = () => deleteDialog.close();
byId('confirm-delete').onclick = () => {
  if (!deleteDialog.open) return;
  deleteDialog.close();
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
  refresh({
    action: 'inspect',
    tableId: table.value,
    expectedItems: selected().items,
    expectedChangeVersion: state.changeVersions?.[target.value],
    changeId: target.value,
    blocks: input,
  });
};
document.addEventListener('ach:project-state', synchronize);
window.addEventListener('pagehide', () => {
  suspended = true;
  clear();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    suspended = false;
    synchronize();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    suspended = true;
    pause();
  } else {
    suspended = false;
    synchronize();
  }
});
window.addEventListener('focus', () => {
  if (!busy && !suspended) synchronize();
});
synchronize();
