import { api } from '/static/api/client.js';
import { createFold, entryFolds } from '/static/shared/fold.js';
import { el } from '/static/utils/dom.js';

const $ = (id) => document.getElementById(id);
const types = {
  SPEC: '仕様書',
  DESIGN: '設計書',
  FLOW: 'フロー図',
  SEQ: 'シーケンス図',
  CLASS: 'クラス図',
};
const states = {
  match: '一致',
  missing: '記述なし',
  different: '相違',
  stale: '比較元が変更済み（stale）',
};
const name = (doc) => types[doc.type] + ' ｜ ' + doc.title + ' (' + doc.id + ')';
const lines = (doc) => doc.content.split(/\r\n?|\n/);
let project;
let documents = new Map();
let related = [];
let revision = 0;
let projectRevision = 0;
const polls = new Set();
const verificationTimeout = 6000;
let retryVerification = false;
let resyncPending = false;
let draft;
const nav = $('app-nav').dataset;

$('projects').href = '/projects' + location.hash;

function option(value, text) {
  const item = el('option', text);
  item.value = value;
  return item;
}

function clearReport() {
  revision++;
  $('feedback').textContent = '';
  $('results').replaceChildren();
  $('report').hidden = true;
  $('compare').disabled = false;
}

function clearChecks() {
  clearReport();
  $('checks').replaceChildren();
  $('related').replaceChildren();
  $('editor').hidden = true;
  $('extract').disabled = false;
  $('message').textContent = '';
  related = [];
}

function cancelPolls() {
  for (const poll of polls) poll.abort();
  polls.clear();
}

function reset(message) {
  projectRevision++;
  retryVerification = false;
  cancelPolls();
  clearChecks();
  project = undefined;
  documents.clear();
  $('spec').replaceChildren();
  $('selection').hidden = $('projects').hidden = true;
  $('project').textContent = '';
  $('message').textContent = message;
  $('reload').disabled = nav.projectState !== 'ready';
}

// コードをコピーするために離れた場合、同じ対象・資料と確認できるまで入力欄をDOMから外す。
function synchronize() {
  if (nav.projectState === 'switching' || nav.projectState === 'error') draft = undefined;
  else if (project && !$('editor').hidden) {
    draft = {
      projectId: project.id,
      specId: $('spec').value,
      documents: JSON.stringify([...documents.values()]),
      related,
      rows: Array.from($('checks').children),
    };
  }
  return load();
}

// 入力の変更は照合結果だけを無効にする。対象の確認は切替・復帰まで有効。
async function verify(
  expectedId,
  expectedName = project?.name,
  controller = new AbortController(),
) {
  if (nav.projectState !== 'ready') return;
  const { signal } = controller;
  const scope = projectRevision;
  const inputRevision = revision;
  const valid = () => scope === projectRevision && !signal.aborted && nav.projectState === 'ready';
  const pending = () => valid() && (polls.has(controller) || inputRevision === revision);
  const timeout = window.setTimeout(() => {
    const stop = pending();
    controller.abort();
    if (!stop) return;
    draft = undefined;
    reset('作業対象の確認がタイムアウトしました。再取得します。');
    retryVerification = true;
  }, verificationTimeout);
  try {
    const { projects, activeProjectId } = await api('/api/projects', { cache: 'no-store', signal });
    if (!valid()) return;
    const id = activeProjectId ?? '';
    const selected = projects.find((item) => item.id === id);
    if (
      id !== nav.activeProjectId ||
      id !== expectedId ||
      (id && !selected) ||
      (expectedName !== undefined && selected?.name !== expectedName)
    ) {
      draft = undefined;
      reset('作業対象が一致しません。同期できない場合はページを再読み込みしてください。');
      if (!resyncPending) {
        resyncPending = true;
        document.dispatchEvent(new window.Event('ach:project-resync'));
      }
      return;
    }
    resyncPending = false;
    return selected ?? null;
  } catch (error) {
    if (pending()) {
      draft = undefined;
      reset(errorText(error));
    }
  } finally {
    window.clearTimeout(timeout);
  }
}

const readDocuments = (projectId) =>
  api('/api/design?' + new URLSearchParams({ projectId }), { cache: 'no-store' });

// 取得時の本文は stale 検出の根拠として残し、表示用の題名だけを更新する。
function refreshTitles(items) {
  for (const { id, title } of items) {
    const doc = documents.get(id);
    if (doc) doc.title = title;
  }
  for (const item of document.querySelectorAll('#spec option, .from option, .to option')) {
    const doc = documents.get(item.value);
    if (doc) item.textContent = name(doc);
  }
  if (related.length) renderRelated();
}

// 2件とも未完了なら次の開始を見送る。遅い応答でも確認期限までは待つ。
async function checkDisplayedProject() {
  if (document.hidden || nav.projectState !== 'ready') return;
  if (retryVerification) return load();
  if (!project || polls.size >= 2) return;
  const poll = new AbortController();
  polls.add(poll);
  try {
    const latest = await verify(project.id, project.name, poll);
    if (poll.signal.aborted || !latest) return;
    for (const older of polls) {
      if (older === poll) break;
      older.abort();
      polls.delete(older);
    }
    if ($('compare').disabled || $('extract').disabled) return;
    const renamed = latest.records?.filter(
      ({ id, title }) => documents.has(id) && documents.get(id).title !== title,
    );
    if (renamed?.length) {
      clearReport();
      refreshTitles(renamed);
    }
  } finally {
    polls.delete(poll);
  }
}

function errorText(error) {
  if (error.status === 403 || !location.hash)
    return '認証できません。サーバーが表示した URL を末尾まで含めて開いてください。';
  if (error.status === 413)
    return '送信上限は16 MiBです。抜粋を短くするか比較を分けてください。';
  if (error.status === 409)
    return '資料や指定行を確認できません。行番号を見直すか資料を再取得してください。';
  return '読み込めませんでした。接続を確認して再試行してください。';
}

async function load() {
  if (nav.projectState !== 'ready') {
    reset(
      nav.projectState === 'error'
        ? '作業対象を確認できません。ページを再読み込みしてください。'
        : '作業対象を確認中…',
    );
    return;
  }
  const expectedName = project?.name;
  reset('資料を取得中…');
  const current = revision;
  try {
    const selected = await verify(nav.activeProjectId, expectedName);
    if (current !== revision || selected === undefined) return;
    if (!selected) {
      draft = undefined;
      $('projects').hidden = false;
      $('message').textContent = '作業対象が選択されていません。';
      return;
    }
    const data = await readDocuments(selected.id);
    if (current !== revision) return;
    const latest = await verify(selected.id, selected.name);
    if (current !== revision || !latest) return;
    project = latest;
    $('project').textContent = '作業対象　' + project.name;
    documents = new Map(data.documents.map((doc) => [doc.id, doc]));
    const specs = data.documents.filter((doc) => doc.type === 'SPEC');
    $('spec').replaceChildren(...specs.map((doc) => option(doc.id, name(doc))));
    $('selection').hidden = !specs.length;
    $('message').textContent = specs.length
      ? ''
      : '仕様書がありません。設計機能で登録後、資料を再取得してください。';
    if (draft?.projectId === project.id && draft.documents === JSON.stringify(data.documents)) {
      $('spec').value = draft.specId;
      related = draft.related;
      renderRelated();
      $('checks').append(...draft.rows);
      $('editor').hidden = false;
    }
    draft = undefined;
  } catch (error) {
    if (current === revision) {
      draft = undefined;
      reset(errorText(error));
    }
  }
}

function configureRow(row) {
  const field = (key) => row.querySelector('.' + key);
  const from = field('from'),
    to = field('to');
  const spec = documents.get($('spec').value);
  from.replaceChildren(...[spec, ...related].map((doc) => option(doc.id, name(doc))));
  function target() {
    const code = !to.value;
    field('design').hidden = code;
    field('target').disabled = code;
    field('code').hidden = !code;
    for (const input of field('code').querySelectorAll('input,textarea')) input.disabled = !code;
    if (!code) {
      const values = lines(documents.get(to.value));
      field('target').replaceChildren(
        ...[...values, '（末尾に追加）'].map((text, i) =>
          option(i + 1, i + 1 + '　' + (text || '（空行）')),
        ),
      );
    }
  }
  function source() {
    const values = lines(documents.get(from.value));
    const choices = values.flatMap((text, i) =>
      text.trim() ? [option(i + 1, i + 1 + '　' + text)] : [],
    );
    field('line').replaceChildren(
      ...(choices.length ? choices : [option('', '本文に比較できる行がありません')]),
    );
    const designs = from.value === spec.id ? related.filter((doc) => doc.type === 'DESIGN') : [];
    to.replaceChildren(
      ...designs.map((doc) => option(doc.id, name(doc))),
      option('', 'コード抜粋'),
    );
    target();
  }
  from.onchange = source;
  to.onchange = target;
  field('start').oninput = () => {
    field('number').value = field('start').value;
  };
  field('remove').onclick = () => {
    clearReport();
    row.remove();
    numberRows();
    $('add').focus();
  };
  source();
}

function numberRows() {
  const rows = $('checks').children;
  Array.from(rows).forEach((row, i) => {
    row.querySelector('legend').textContent = '比較 ' + (i + 1);
    row.querySelector('.remove').hidden = rows.length === 1;
  });
}

function addRow() {
  clearReport();
  const row = $('row').content.firstElementChild.cloneNode(true);
  configureRow(row);
  $('checks').append(row);
  numberRows();
  row.querySelector('.from').focus();
}

function readRow(row, index) {
  const value = (key) => row.querySelector('.' + key).value;
  const fromId = value('from'),
    fromLine = Number(value('line'));
  const rule = { fromId, fromLine, sourceText: lines(documents.get(fromId))[fromLine - 1] };
  if (value('expected').trim()) rule.expected = value('expected');
  if (value('to')) return { ...rule, toId: value('to'), toLine: Number(value('target')) };
  const code = {
    path: value('path').trim(),
    startLine: Number(value('start')),
    content: value('content'),
  };
  const toLine = Number(value('number'));
  if (
    !code.path ||
    !Number.isSafeInteger(code.startLine) ||
    !Number.isSafeInteger(toLine) ||
    toLine < code.startLine ||
    toLine > code.startLine + lines(code).length
  ) {
    $('feedback').textContent =
      '比較 ' +
      (index + 1) +
      ' のパスと行番号を確認してください。抜粋内または末尾の次の行を指定できます。';
    return null;
  }
  return { ...rule, code, toLine };
}

const documentFold = entryFolds();
function renderRelated() {
  const list = el('ul');
  for (const doc of related) {
    const item = el('li');
    const details = el('details');
    details.append(
      el('summary', name(doc)),
      el(
        'pre',
        lines(doc)
          .map((text, i) => i + 1 + '　' + text)
          .join('\n'),
      ),
    );
    item.append(documentFold(details, doc.id));
    list.append(item);
  }
  if (!related.length) {
    $('related').replaceChildren(el('h3', '関連資料なし。仕様書とコードを比較できます。'));
    return;
  }
  const fold = createFold('consistency-related', '関連資料');
  fold.count.textContent = related.length + ' 件';
  fold.element.append(list);
  $('related').replaceChildren(fold.element);
}

function position(label, item) {
  const block = el('div');
  block.append(
    el(
      'strong',
      label + '　' + (item.path ?? name(documents.get(item.id))) + '　' + item.line + ' 行目',
    ),
    el('pre', item.text === null ? '（行なし）' : item.text.trim() ? item.text : '（空行）'),
  );
  return block;
}

function renderResults({ results, uncheckedIds }, checks) {
  const output = $('results');
  const unchecked = createFold('consistency-unchecked', '未確認の資料');
  unchecked.count.textContent = uncheckedIds.length + ' 件';
  if (uncheckedIds.length) {
    const list = el('ul');
    for (const id of uncheckedIds) list.append(el('li', name(documents.get(id))));
    unchecked.element.append(
      el('p', '有効な比較がない資料です。比較元が変更済みの照合は含めません。'),
      list,
    );
  } else unchecked.element.append(el('p', 'すべての資料に有効な比較があります。'));
  const compared = createFold('consistency-results', '比較の結果');
  compared.count.textContent = results.length + ' 件';
  compared.note.classList.add('attention');
  compared.note.textContent = ['different', 'missing', 'stale']
    .map((key) => [states[key], results.filter((row) => row.status === key).length])
    .filter(([, size]) => size)
    .map(([label, size]) => label + ' ' + size + '件')
    .join('・');
  // 照合を頼んだ直後の結果を、閉じた中に出さない。
  compared.element.open = true;
  output.replaceChildren(unchecked.element, compared.element);
  results.forEach(({ status, source, target, difference, suggestion, expected }, i) => {
    const card = el('article');
    const pair = el('div', undefined, 'pair');
    pair.append(position('比較元', source), position('比較先', target));
    card.append(el('h3', '比較 ' + (i + 1) + '　' + states[status], status), pair);
    if (status === 'stale')
      card.append(
        el('strong', '取得時の記述'),
        el('pre', checks[i].sourceText),
        el('p', '資料を再取得して比較を設定し直してください。'),
      );
    if (difference) card.append(el('p', difference));
    if (expected) card.append(el('strong', '期待する記述'), el('pre', expected));
    if (suggestion) card.append(el('strong', '更新案'), el('p', suggestion));
    compared.element.append(card);
  });
  $('report').hidden = false;
  $('heading').focus();
}

async function request(checks) {
  if (!project || nav.projectState !== 'ready') return;
  const comparing = !!checks;
  if (comparing) clearReport();
  else clearChecks();
  const current = revision;
  const projectId = project.id,
    specId = $('spec').value;
  const button = $(comparing ? 'compare' : 'extract');
  const notice = $(comparing ? 'feedback' : 'message');
  button.disabled = true;
  notice.textContent = comparing ? '照合中…' : '抽出中…';
  try {
    const selected = await verify(projectId);
    if (current !== revision || !selected) return;
    const data = await api('/api/consistency', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, expectedProjectId: projectId, specId, checks }),
    });
    if (current !== revision) return;
    // POST 後の確認応答が保留中に切り替わる場合がある。題名の取得後も対象を照合する。
    const confirmed = await verify(projectId);
    if (current !== revision || !confirmed) return;
    const snapshot = await readDocuments(projectId);
    if (current !== revision) return;
    const latest = await verify(projectId);
    if (current !== revision || !latest) return;
    if (data.projectId !== projectId || data.specId !== specId) return load();
    const present = new Set(snapshot.documents.map((doc) => doc.id));
    if (!present.has(specId) || data.related.some((doc) => !present.has(doc.id))) return load();
    // 手動照合で確定した題名や結果に、それ以前の定期確認を反映しない。
    cancelPolls();
    refreshTitles(snapshot.documents);
    $('project').textContent = '作業対象　' + latest.name;
    const ids = data.related.map((doc) => doc.id);
    if (
      ids.some((id) => !documents.has(id)) ||
      (comparing && (ids.length !== related.length || related.some((doc) => !ids.includes(doc.id))))
    ) {
      notice.textContent = '関連資料が変わりました。資料を再取得してください。';
      return;
    }
    notice.textContent = '';
    if (comparing) renderResults(data, checks);
    else {
      related = ids.map((id) => documents.get(id));
      renderRelated();
      $('editor').hidden = false;
      button.disabled = false;
      addRow();
    }
  } catch (error) {
    if (current === revision && error.status === 409) await verify(projectId);
    if (current === revision) notice.textContent = errorText(error);
  } finally {
    if (current === revision) button.disabled = false;
  }
}

$('reload').onclick = $('refresh').onclick = () => {
  draft = undefined;
  return load();
};
$('spec').onchange = clearChecks;
$('extract').onclick = () => request();
$('add').onclick = addRow;
$('editor').oninput = $('editor').onchange = clearReport;
$('editor').onsubmit = (event) => {
  event.preventDefault();
  if ($('compare').disabled) return;
  const checks = Array.from($('checks').children, readRow);
  if (checks.every(Boolean)) request(checks);
};
$('again').onclick = () => $('editor').requestSubmit();
window.addEventListener('pageshow', (event) => {
  if (event.persisted) synchronize();
});
document.addEventListener('ach:project-state', synchronize);
window.addEventListener('focus', synchronize);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') synchronize();
});
window.setInterval(checkDisplayedProject, 2000);
load();
