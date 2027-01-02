import { api } from '/static/api/client.js';
import { bindFold, entryFolds, reveal } from '/static/shared/fold.js';
import { signedList, signedText, signerNote } from '/static/shared/signoff.js';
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
const confirmDialog = byId('confirm-dialog');
bindFold(byId('checks-fold'), 'security-checks');
bindFold(byId('results-fold'), 'security-results');
const resultFold = entryFolds();
let state;
let busy = false;
let revision = 0;
let resyncRequested = false;
let suspended = false;
let draft;
let confirming;
// この画面で直前に検査した記録の ID。件数は保持せず、読み込むたびに数え直す。
let inspected;
// 送信した検査。応答待ち中に画面を離れても、戻った後の読み込みで結果を受け取る。
let submitted;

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

const standingText = {
  excluded: '再提案前などの対象外の変更案',
  carried: '再提案前の変更案に残る指摘',
  covered: '以後の検査で検査し直し済み',
  confirmed: '人が確認済み',
  stale: '要再確認',
};

const range = (s) => s.path + '（' + s.startLine + '〜' + s.endLine + ' 行）';

// 何を確かめたことになるかを、押す前に示す。
function askConfirm(result) {
  confirming = result;
  const { findings, unchecked, activeChangeId, changeId } = result;
  byId('confirm-target').textContent =
    '記録 ' +
    result.id +
    ' ／ 候補 ' +
    findings.length +
    ' 件 ／ 現在の変更案 ' +
    activeChangeId +
    (activeChangeId === changeId ? '' : '（検査時は ' + changeId + '）');
  const places = findings.length
    ? findings.map((f) => f.path + '（' + f.line + ' 行目） ' + (state.checks[f.item] ?? f.item))
    : (result.scanned?.map(range) ?? ['検査したファイルの記録がありません。']);
  byId('confirm-places').replaceChildren(...places.map((text) => el('li', text)));
  byId('confirm-unchecked').textContent = unchecked.length
    ? '次のファイルは、現在の変更案で検査していません：' +
      unchecked.join('、') +
      '。残っているファイルは、先に検査してください。名前変更や削除で検査できない場合だけ、移した先も含めて問題がないことを自分で確かめてから進めてください。'
    : '';
  byId('confirm-signer').replaceChildren(signerNote(document, state.signer));
  confirmDialog.showModal();
}

function clearOutcome() {
  byId('outcome').classList.remove('remaining');
  byId('outcome').replaceChildren();
  byId('outcome-actions').replaceChildren();
}

const isUnresolved = (row) => ['stale', 'found', 'carried'].includes(row.standing);

// 対象の変更や送信前の入力エラーでは、前回の結果を今回のものとして残さない。
function forgetOutcome() {
  if (inspected) message.textContent = '';
  inspected = undefined;
  clearOutcome();
}

// 検査した場所に、今回の結果と、ほかに残る記録（全変更案の合計）を分けて示す。判定はサーバーの値を使う。
// 履歴の見出しの「以前の検査」とは分け方が違うため、同じ言葉を使わない。
function showOutcome(results) {
  clearOutcome();
  const result = results.find((row) => row.id === inspected);
  if (!result) {
    inspected = undefined;
    return 0;
  }
  const rest = results.filter((row) => row !== result && isUnresolved(row));
  const stale = rest.filter((row) => row.standing === 'stale').length;
  const found = rest.length - stale;
  const { findings, standing } = result;
  const lines = [
    el(
      'p',
      '今回の検査：指摘の候補' +
        (findings.length ? ' ' + findings.length + '件' : 'なし') +
        (standingText[standing] ? '（' + standingText[standing] + '）' : ''),
    ),
  ];
  const link = (text, id) => {
    const button = el('button', text);
    button.type = 'button';
    button.onclick = () => openEntry(id);
    byId('outcome-actions').append(button);
  };
  if (isUnresolved(result)) link('今回の記録を開く', result.id);
  if (rest.length) {
    byId('outcome').classList.add('remaining');
    lines.unshift(el('strong', '今回のほかに、確認が必要な記録が残っています'));
    lines.push(
      el(
        'p',
        '今回のほか（全変更案の合計）：' +
          [found && '指摘あり ' + found + '件', stale && '要再確認 ' + stale + '件']
            .filter(Boolean)
            .join('・'),
      ),
      el(
        'p',
        '次にすること：記録を開き、問題があれば直して検査し直します。なければ「確認済みにする」を押します。',
      ),
    );
    link(
      rest.length > 1
        ? '残っている' + rest.length + '件のうち、一番新しい記録を開く'
        : '残っている記録を開く',
      rest.at(-1).id,
    );
  }
  byId('outcome').append(...lines);
  return rest.length;
}

function openEntry(id) {
  document.dispatchEvent(new window.CustomEvent('ach:workflow', { detail: 'history' }));
  const entry = Array.from(byId('results').children).find((node) => node.dataset.resultId === id);
  reveal(entry);
  entry.querySelector('summary').focus();
}

function historyEntry(result, open) {
  const entry = el('details');
  entry.dataset.resultId = result.id;
  const unresolved = isUnresolved(result);
  const status = standingText[result.standing] ?? '現在の変更案の検査結果';
  const summary = el(
    'summary',
    status +
      ' ｜ 候補 ' +
      result.findings.length +
      ' 件' +
      (unresolved && result.findings.length ? '（解決は未確認）' : '') +
      ' ｜ ' +
      result.table.name +
      ' ｜ ' +
      new Date(result.checkedAt).toLocaleString('ja-JP'),
    ['stale', 'carried'].includes(result.standing) ? 'stale' : 'current',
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
  if (result.scanned) {
    entry.append(el('p', '検査した範囲：' + result.scanned.map(range).join('、')));
  } else if (unresolved) {
    entry.append(
      el('p', '検査したファイルの記録がない以前の形式です。検査し直しても、この記録は残ります。'),
    );
  }
  const confirmed = (result.confirmations ?? []).map(signedText);
  if (confirmed.length) entry.append(el('p', '確認済みにした日時：' + confirmed[0]));
  if (confirmed.length > 1)
    entry.append(signedList(document, '確認済みにしたすべての記録', confirmed));
  if (result.confirmable) {
    const button = el('button', '確認済みにする');
    button.type = 'button';
    button.onclick = () => {
      askConfirm(result);
    };
    entry.append(button);
  } else if (unresolved) {
    entry.append(
      el(
        'p',
        '現在の変更案 ' +
          result.activeChangeId +
          ' を同じ観点表（削除済みなら別の表）で検査すると、この記録を確認済みにできます。',
      ),
    );
  }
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
  if (confirmDialog.open) confirmDialog.close();
  confirming = undefined;
  if (!keepDraft) draft = inspected = submitted = undefined;
  clearOutcome();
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
  clearOutcome();
  if (body?.action === 'inspect') inspected = submitted = undefined;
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
      const response = api(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, projectId: id }),
      });
      if (body.action === 'inspect')
        submitted = {
          tableId,
          changeId,
          done: response.then(
            (row) => row.id,
            () => undefined,
          ),
        };
      const result = await response;
      if (!current(version, id)) return;
      if (body.action === 'create') tableId = result.id;
    }
    const inspection = submitted;
    if (inspection) {
      const resultId = await inspection.done;
      if (!current(version, id)) return;
      inspected = resultId;
      ({ tableId, changeId } = inspection);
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
    if (!target.value) target.value = '';
    // 応答待ち中に離れた場合は、変更案を選び直しても入力欄が残っていない。
    if (!target.value || !blocks.children.length) resetBlocks();
    showTarget();
    const results = byId('results');
    results.replaceChildren();
    // 工程完了チェックと同じサーバーの判定を数える。画面では判定し直さない。
    const count = (latest, ...kinds) =>
      data.results.filter((row) => row.latest === latest && kinds.includes(row.standing)).length;
    const stale = count(true, 'stale');
    byId('results-count').textContent = data.results.length + '件';
    const found = count(true, 'found');
    const earlier = count(false, 'stale', 'found', 'carried');
    byId('results-note').textContent = [
      stale && '要再確認 ' + stale + '件',
      found && '最新の検査で指摘の候補あり ' + found + '件',
      earlier && '以前の検査に未確認の指摘か要再確認あり ' + earlier + '件',
    ]
      .filter(Boolean)
      .join('・');
    if (inspection) byId('results-fold').open = true;
    for (const [i, result] of data.results.slice().reverse().entries())
      results.append(historyEntry(result, i === 0));
    if (!data.results.length) results.append(el('p', '検査履歴はありません。'));
    resyncRequested = false;
    workspace.hidden = workspace.disabled = false;
    const remaining = showOutcome(data.results);
    submitted = undefined;
    message.textContent = inspection
      ? inspected
        ? '検査しました。' + (remaining ? '今回のほかに、確認が必要な記録が残っています。' : '')
        : '検査の結果を確認できません。検査履歴に記録がなければ、もう一度検査してください。'
      : !body
        ? ''
        : body.action === 'delete'
          ? '観点表を削除しました。'
          : body.action === 'confirm'
            ? '記録を確認済みにしました。'
            : '観点表を保存しました。';
    if (inspected && inspection) {
      byId('outcome').focus();
      // 案内の下のボタンまで、スクロールせずに見えるようにする。
      byId('outcome-actions').scrollIntoView?.({ block: 'nearest' });
    } else if (body || inspection) message.focus();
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
  forgetOutcome();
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
byId('cancel-confirm').onclick = () => confirmDialog.close();
byId('accept-confirm').onclick = () => {
  if (!confirmDialog.open || !confirming) return;
  const { id, activeChangeId, unchecked } = confirming;
  const items = state.tables.find((row) => row.id === confirming.table.id)?.items ?? null;
  confirmDialog.close();
  refresh({
    action: 'confirm',
    resultId: id,
    expectedChangeVersion: state.changeVersions?.[activeChangeId],
    expectedItems: items,
    acceptedUnchecked: unchecked,
  });
};
byId('inspection').onsubmit = (event) => event.preventDefault();
byId('inspect').onclick = () => {
  if (byId('inspect').disabled || busy) return;
  forgetOutcome();
  if (!byId('inspection').reportValidity()) return;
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
