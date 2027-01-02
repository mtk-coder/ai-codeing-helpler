import { showGeneration } from '/static/utils/dom.js';
import { api } from '/static/api/client.js';
import { bindFold, entryFolds } from '/static/shared/fold.js';
import { signedList, signedText, signerNote } from '/static/shared/signoff.js';

const byId = (id) => document.getElementById(id);
const element = (tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};
function option(value, label) {
  const node = element('option', label);
  node.value = value;
  return node;
}
bindFold(byId('items-fold'), 'inspection-items');
bindFold(byId('history-fold'), 'inspection-history');
// 閉じた中に未入力の観点があると、ブラウザーが入力欄を示せない。
byId('items-fold').addEventListener('invalid', () => (byId('items-fold').open = true), true);
const runFold = entryFolds();
const purpose = byId('purpose'),
  table = byId('table'),
  target = byId('target');
const task = byId('task');
const query = new URLSearchParams(location.search);
if (Array.from(purpose.options).some((o) => o.value === query.get('purpose')))
  purpose.value = query.get('purpose');
let selectedTask = '';
let invalidTask = false;
const invalidMessage = '指定されたタスクが見つかりません。タスクを選び直してください。';
const moduleUrl = '/shared/attachments.js';
const shared = import(moduleUrl).catch(() => null);
let unmount;
let checkDraft;
import('/static/shared/draft-check.js')
  .then(({ mountCheck }) => {
    checkDraft = mountCheck(
      byId('items'),
      () => data?.projectId,
      () => !invalidTask,
      () => ({
        kind: 'CHECKLIST',
        title: byId('title').value,
        purpose: purpose.value,
        items: Array.from(byId('items').querySelectorAll('textarea'), (row) => row.value),
      }),
    );
  })
  .catch(() => {});
let mountVersion = 0;
async function attachments() {
  const version = ++mountVersion;
  unmount?.();
  unmount = undefined;
  const container = byId('attachments');
  container.replaceChildren();
  if (invalidTask) return;
  const tools = await shared;
  if (stopped || version !== mountVersion) return;
  if (!tools) {
    container.textContent =
      '添付とMarkdownプレビューは現在利用できません。本文は直接入力できます。';
    return;
  }
  unmount = tools.mountAttachments(container, {
    projectId: data.projectId,
    kind: 'inspection',
    ownerId: table.value || undefined,
    onImport({ text }) {
      if (
        stopped ||
        version !== mountVersion ||
        workspace.hidden ||
        workspace.inert ||
        !text.trim()
      )
        return;
      const blank = Array.from(byId('items').querySelectorAll('textarea')).find(
        (input) => !input.value && !input.dataset.id,
      );
      const input = blank ?? addRow();
      checkDraft?.reset();
      input.value = text;
      edited = true;
      byId('items-fold').open = true;
      summarizeItems();
      input.focus();
      message.textContent = '下書きに追加しました。内容を確認して表を保存してください。';
    },
  });
}
function assignment() {
  const setting = data.taskSettings?.find((s) => s.taskId === task.value);
  byId('assignment').hidden = !setting;
  if (!setting) return;
  const link = data.taskChecklists.find(
    (x) => x.taskId === task.value && x.purpose === purpose.value,
  );
  const source = { manual: '手動', auto: '自動', missing: '未設定' }[link.source];
  byId('resolution').textContent = source + ' · ' + (link.title ?? '表なし') + '　' + link.reason;
  byId('assign').disabled = byId('assignStep').disabled = !table.value;
  byId('reset').disabled = setting.manual?.[purpose.value] === undefined;
  byId('step').hidden = !setting.stepId;
  const stepId = setting.stepDefaults?.[purpose.value];
  byId('stepName').textContent =
    '工程「' +
    setting.stepTitle +
    '」の既定 · ' +
    (data.checklists.find((t) => t.id === stepId)?.title ?? (stepId ? '利用不可' : '未設定'));
  byId('resetStep').disabled = stepId === undefined;
}
function assign(reset, step) {
  const setting = data.taskSettings.find((s) => s.taskId === task.value);
  submit({
    action: 'assign',
    taskId: task.value,
    purpose: purpose.value,
    checklistId: reset ? null : table.value,
    stepId: step ? setting.stepId : undefined,
  });
}
byId('assign').onclick = () => assign(false, false);
byId('reset').onclick = () => assign(true, false);
byId('assignStep').onclick = () => assign(false, true);
byId('resetStep').onclick = () => assign(true, true);
byId('new').onclick = () => {
  if (!discard(true, false)) return;
  table.value = '';
  edit();
  byId('title').focus();
};
task.onchange = () => {
  if (!discard(true, true)) {
    task.value = selectedTask;
    return;
  }
  if (task.selectedIndex < 0 || task.selectedOptions[0].disabled) return;
  selectedTask = task.value;
  if (invalidTask) {
    target.selectedIndex = -1;
    invalidTask = false;
    workspace.disabled = false;
    message.textContent = '';
  }
  if (task.value) target.value = task.value;
  render();
  document.dispatchEvent(new document.defaultView.Event('ach:selection'));
};
const endpoint = '/api/inspection';
let data;
let selectedPurpose;
let selectedTable;
let edited = false;
const pending = new Set();
byId('editor').oninput = () => {
  edited = true;
  summarizeItems();
};
// 閉じていても、件数と対応が必要な数は見出しに残す。
function summarizeItems() {
  const items = Array.from(byId('items').querySelectorAll('textarea'));
  const blank = items.filter((input) => !input.value.trim()).length;
  byId('items-count').textContent = items.length + '件';
  byId('items-note').textContent = blank ? '未入力 ' + blank + '件' : '';
}
// 削除した観点表では確認し直せない。以後に別の表で全項目が適合した対象は、対応済みとして数えない。
function replaced(run, later) {
  return (
    run.tableChange === 'deleted' &&
    later.some(
      (next) =>
        next.targetId === run.targetId &&
        !next.needsReview &&
        next.items.length > 0 &&
        next.items.every((item) => item.status === 'pass'),
    )
  );
}
function summarizeHistory() {
  const runs = data.inspections.filter((run) => run.purpose === purpose.value);
  // 確認し直した対象は、同じ観点表での最新の記録だけを数える。記録は古い順に並ぶ。
  const newest = new Map(
    runs.map((run) => [JSON.stringify([run.targetId, run.checklistId]), run]),
  );
  const latest = runs
    .filter((run) => newest.get(JSON.stringify([run.targetId, run.checklistId])) === run)
    .filter((run, i, all) => !replaced(run, all.slice(i + 1)));
  const stale = latest.filter((run) => run.needsReview).length;
  const open = latest.filter(
    (run) => !run.needsReview && run.items.some((item) => item.status === 'pending'),
  ).length;
  // 適合の後から以前の記録へ付けた不適合は、サーバーが判定の順を比べて示す。
  const failed =
    latest.filter((run) => !run.needsReview && run.items.some((item) => item.status === 'fail'))
      .length + runs.filter((run) => data.lateFailures?.includes(run.id)).length;
  byId('history-count').textContent = runs.length + '件';
  byId('history-note').textContent = [
    pending.size && '未保存の判定 ' + pending.size + '件',
    stale && '要再確認 ' + stale + '件',
    failed && '不適合あり ' + failed + '件',
    open && '未確認の項目あり ' + open + '件',
  ]
    .filter(Boolean)
    .join('・');
}
function discard(includeTable, includeResults) {
  return (
    !((includeTable && edited) || (includeResults && pending.size)) ||
    confirm('未保存の入力を破棄して続けますか？')
  );
}
const workspace = byId('workspace');
const message = byId('message');
byId('projects').href = '/projects' + location.hash;
byId('reload').onclick = () => location.reload();
function startState() {
  byId('start').disabled = invalidTask || !table.value || !target.value;
  if (invalidTask) {
    byId('hint').textContent = invalidMessage;
    return;
  }
  byId('hint').textContent = !target.value
    ? '対象がありません。タスクや設計資料などを登録してください。'
    : !table.value
      ? '観点表を選択するか、新しい表を保存してください。'
      : '保存した表の内容を新しい記録に複製します。編集中の変更は先に保存してください。';
}
target.onchange = startState;

function addRow(item = {}) {
  checkDraft?.reset();
  const row = element('p');
  row.className = 'item';
  const label = element('label', '観点 ');
  const input = element('textarea');
  input.required = true;
  input.placeholder = '例　空欄のまま保存できないか';
  input.value = item.text ?? '';
  if (item.id) input.dataset.id = item.id;
  label.append(input);
  const remove = element('button', '項目を削除');
  remove.type = 'button';
  remove.onclick = () => {
    const next = row.nextElementSibling ?? row.previousElementSibling;
    edited = true;
    checkDraft?.reset();
    row.remove();
    summarizeItems();
    (next?.querySelector('textarea') ?? byId('add')).focus();
  };
  const preview = element('details');
  preview.className = 'fold';
  const body = element('div');
  preview.append(element('summary', 'プレビュー'), body);
  preview.ontoggle = async () => {
    if (!preview.open) return;
    const tools = await shared;
    if (tools) tools.renderMarkdown(body, input.value);
    else body.textContent = input.value;
  };
  input.oninput = () => {
    preview.open = false;
  };
  row.append(label, remove, preview);
  byId('items').append(row);
  summarizeItems();
  return input;
}
function edit() {
  checkDraft?.reset();
  checkDraft?.refresh();
  assignment();
  attachments();
  selectedTable = table.value;
  edited = false;
  const selected = data.checklists.find((x) => x.id === table.value);
  byId('title').value = selected?.title ?? '';
  byId('items').replaceChildren();
  summarizeItems();
  for (const item of selected?.items ?? [{}]) addRow(item);
  byId('remove').disabled = !selected;
  byId('heading').textContent = selected ? '観点表を編集' : '観点表を作成';
  startState();
}

function counts(run) {
  const count = (status) => run.items.filter((item) => item.status === status).length;
  return (
    (run.needsReview ? '要再確認　' : '') +
    '未確認 ' +
    count('pending') +
    '　適合 ' +
    count('pass') +
    '　不適合 ' +
    count('fail')
  );
}

// 判定ごとの最後の記録。まだ判定していない項目には何も示さない。
const judgedText = (run, item) =>
  item.status === 'pending' ? '' : '判定した日時：' + signedText(run.signoffs?.items[item.id]);

// 判定し直した分も含めて、この記録で行った判定をすべて示す。
function judgements(run) {
  const names = new Map(run.items.map((item) => [item.id, item.text.split('\n', 1)[0].slice(0, 40)]));
  const lines = (run.signoffs?.history ?? []).map(
    (row) =>
      signedText(row) +
      '：' +
      (row.status === 'pass' ? '適合' : '不適合') +
      '「' +
      (names.get(row.itemId) ?? row.itemId) +
      '」',
  );
  const box = signedList(document, 'これまでの判定', lines);
  box.classList.add('judgements');
  box.hidden = !lines.length;
  return box;
}

function resultForm(run, item, progress) {
  const form = element('form');
  const status = element('select');
  status.append(option('', '未確認'), option('pass', '適合'), option('fail', '不適合'));
  status.value = item.status === 'pending' ? '' : item.status;
  const heading = element('h3', item.text);
  form.append(heading);
  shared.then((tools) => {
    if (tools && heading.isConnected) tools.renderMarkdown(heading, item.text);
  });
  function field(title, control, value) {
    const label = element('label', title + ' ');
    if (value !== undefined) control.value = value;
    control.required = true;
    label.append(control);
    const row = element('p');
    row.append(label);
    form.append(row);
    return control;
  }
  field('判定', status);
  const location = field('該当箇所', element('input'), item.location);
  location.placeholder = '例 src/save.js 12行目';
  const reason = field('確認結果・理由', element('textarea'), item.reason);
  const signed = element('p', judgedText(run, item));
  signed.className = 'signed';
  signed.hidden = !signed.textContent;
  form.append(signed);
  if (run.needsReview) {
    status.disabled = true;
    location.readOnly = reason.readOnly = true;
  } else {
    const output = element('output');
    const button = element('button', '結果を保存');
    form.append(button, output);
    form.oninput = () => {
      pending.add(form);
      output.textContent = '未保存';
      summarizeHistory();
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      submit(
        {
          action: 'record',
          inspectionId: run.id,
          itemId: item.id,
          status: status.value,
          location: location.value,
          reason: reason.value,
        },
        () => {
          pending.delete(form);
          form.dispatchEvent(new document.defaultView.Event('ach:saved', { bubbles: true }));
          progress.textContent = counts(run);
          signed.textContent = judgedText(run, item);
          signed.hidden = false;
          const before = form.parentElement.querySelector('.judgements');
          const after = judgements(run);
          after.open = before.open;
          before.replaceWith(after);
          summarizeHistory();
          output.textContent = '保存しました。';
          button.focus();
        },
      );
    };
  }
  return form;
}

const tableReasons = {
  changed: '観点表の項目が変わったため、この記録は読み取り専用です。',
  deleted: '観点表が削除されたため、この記録は読み取り専用です。',
};
// 変わった資料を示し、見直す資料をここから開けるようにする。
function changedMaterials({ unreadable, materials }) {
  const reason = element(
    'strong',
    unreadable
      ? '確認を始めた時の設計資料の記録を読めないため、この記録は読み取り専用です。'
      : '確認を始めた後に、関係する設計資料が変わったため、この記録は読み取り専用です。',
  );
  const list = element('ul');
  for (const { id, label, missing } of materials) {
    const item = element('li', missing ? label : undefined);
    if (!missing) {
      const link = element('a', label);
      link.href =
        '/design?' + new URLSearchParams({ view: 'documents', document: id }) + location.hash;
      item.append(link);
    }
    list.append(item);
  }
  return materials.length ? [reason, list] : [reason];
}
// 履歴だけの表示には開始ボタンも表の編集欄もないため、操作できる画面へ移る。
function moveTo(view) {
  if (document.body.dataset.view === 'history')
    document.dispatchEvent(
      new document.defaultView.CustomEvent('ach:workflow', { detail: view }),
    );
}
function retryButton(run, tables) {
  const sameTable = tables.some((x) => x.id === run.checklistId);
  const retry = element('button', sameTable ? '再確認用に表と対象を選択' : '別の観点表で確認する');
  retry.onclick = () => {
    if (!discard(true, false)) return;
    table.value = sameTable ? run.checklistId : (tables[0]?.id ?? '');
    target.value = run.targetId;
    edit();
    byId('hint').textContent = sameTable
      ? '現在の表と対象を選択しました。内容を確かめてから再確認を開始してください。'
      : '対象を選択しました。使う観点表を選んでから確認を開始してください。';
    if (tables.length) {
      moveTo('check');
      table.focus();
      return;
    }
    moveTo('tables');
    message.textContent =
      'この用途の観点表がありません。表を保存してから「確認開始」へ進んでください。対象は選択済みです。';
    message.focus();
  };
  return retry;
}

function render(id, wanted) {
  selectedPurpose = purpose.value;
  pending.clear();
  const tables = data.checklists.filter((x) => x.purpose === purpose.value);
  table.replaceChildren(
    option('', '新規作成'),
    ...tables.map((x) => option(x.id, x.title + ' · ' + x.items.length + '項目 · ' + x.id)),
  );
  const resolved = data.taskChecklists?.find(
    (x) => x.taskId === task.value && x.purpose === purpose.value,
  );
  table.value =
    tables.find((x) => x.id === id)?.id ??
    (resolved ? (resolved.checklistId ?? '') : (tables[0]?.id ?? ''));
  edit();
  const history = byId('history');
  history.replaceChildren();
  const runs = data.inspections.filter((x) => x.purpose === purpose.value).reverse();
  byId('count').textContent = runs.length
    ? 'この用途の全記録 ' + runs.length + '件（新しい順）'
    : 'この用途の記録はありません。';
  for (const run of runs) {
    const section = element('section');
    const details = element('details');
    const summary = element('summary', run.title + ' · ' + run.targetTitle);
    const progress = element('span', counts(run));
    progress.className = 'progress';
    summary.append(progress);
    details.append(summary, element('small', '対象 ' + run.targetId + ' / 記録 ' + run.id));
    const started = element('p', '確認を始めた日時：' + signedText(run.signoffs?.started));
    started.className = 'signed';
    details.append(started, judgements(run));
    if (run.needsReview) {
      if (run.tableChange) details.append(element('strong', tableReasons[run.tableChange]));
      if (run.materialChange) details.append(...changedMaterials(run.materialChange));
      if (run.targetChange ?? !run.tableChange)
        details.append(element('strong', '対象の変更・削除により、この記録は読み取り専用です。'));
      if (!data.targets.some((x) => x.id === run.targetId))
        details.append(element('p', '同じ対象を選択できません。別の対象を選んでください。'));
      else if (tables.some((x) => x.id === run.checklistId))
        details.append(element('p', '判定は引き継がれません。'), retryButton(run, tables));
      else
        details.append(
          element(
            'p',
            '同じ観点表では確認し直せません。別の観点表で確認してください。判定は引き継がれません。',
          ),
          retryButton(run, tables),
        );
    }
    if (!run.needsReview) details.append(signerNote(document, data.signer));
    for (const item of run.items) details.append(resultForm(run, item, progress));
    section.append(runFold(details, run.id, wanted ? run.id === wanted : run === runs[0]));
    if (run.id === wanted) section.setAttribute('aria-current', 'true');
    history.append(section);
  }
  summarizeHistory();
}
async function load(id) {
  const next = await api(endpoint);
  if (!(await verifyProject(next.projectId)) || stopped) return;
  const initial = !data;
  if (query.has('projectId') && (query.getAll('projectId').length !== 1 || query.get('projectId') !== next.projectId)) return mismatch();
  const wanted = initial ? query.get('taskId') : selectedTask || null;
  data = next;
  const targetIds = new Set(data.targets.map((x) => x.id));
  task.replaceChildren(
    option('', '表のみ管理'),
    ...(data.taskSettings ?? []).map((s) => {
      const choice = option(s.taskId, s.title + ' · ' + s.taskId);
      choice.disabled = !targetIds.has(s.taskId);
      if (s.planId) choice.dataset.planId = s.planId;
      return choice;
    }),
  );
  // 明示指定が空・重複・削除済みなら、先頭の別対象にフォールバックしない。
  if (wanted !== null) task.value = wanted;
  invalidTask =
    wanted !== null &&
    (!wanted ||
      (initial && query.getAll('taskId').length !== 1) ||
      task.selectedIndex < 0 ||
      task.selectedOptions[0].disabled ||
      (initial &&
        query.has('planId') &&
        (query.getAll('planId').length !== 1 ||
          query.get('planId') !== task.selectedOptions[0].dataset.planId)));
  if (invalidTask) task.selectedIndex = -1;
  // disabled な fieldset でも最初の legend 内のタスク選択は操作できる。
  workspace.disabled = invalidTask;
  selectedTask = task.value;
  byId('project').textContent = data.name;
  // 工程完了チェックのリンクは、タスクではなく確認する変更案を対象に指定する。
  const requested = initial ? query.get('targetId') : null;
  const previous = requested ?? (target.value || selectedTask);
  target.replaceChildren(...data.targets.map((x) => option(x.id, x.title + ' · ' + x.id)));
  if (targetIds.has(previous)) target.value = previous;
  if (!data.targets.length) target.append(option('', '対象が登録されていません'));
  const lost = requested !== null && !targetIds.has(requested);
  if (invalidTask || lost) target.selectedIndex = -1;
  // 工程完了チェックのリンクは、確認する記録も指定する。
  const linked = initial ? query.get('inspectionId') : null;
  const gone =
    linked !== null &&
    !data.inspections.some((run) => run.id === linked && run.purpose === purpose.value);
  render(id, linked);
  workspace.hidden = false;
  if (linked && !gone) {
    byId('history-fold').open = true;
    byId('history').querySelector('[aria-current] summary').focus();
  }
  message.textContent = invalidTask
    ? invalidMessage
    : gone
      ? '指定された確認記録が見つかりません。確認履歴から選び直してください。'
    : lost
      ? '指定された確認対象が見つかりません。変更または削除された可能性があります。対象を選び直してください。'
      : '';
}
const nav = byId('app-nav');
let stopped = false;
let saving = false;
let checking = 0;
let started = false;
function mismatch() {
  stop(new Error('プロジェクトが切り替わりました。再読み込みしてください。'));
  document.dispatchEvent(new document.defaultView.Event('ach:project-resync'));
}
async function verifyProject(id) {
  if (stopped) return false;
  let current;
  try {
    current = await api('/api/projects', { cache: 'no-store' });
  } catch {
    stop(new Error('プロジェクトを確認できません。再読み込みしてください。'));
    return false;
  }
  if (stopped) return false;
  const { projectState, activeProjectId } = nav.dataset;
  if (projectState && projectState !== 'ready') {
    stop(new Error('プロジェクトを確認できません。再読み込みしてください。'));
    return false;
  }
  if (
    current.activeProjectId !== id ||
    (data && data.projectId !== id) ||
    (projectState && activeProjectId !== id)
  ) {
    mismatch();
    return false;
  }
  return true;
}
async function resume() {
  if (!data || stopped || nav.dataset.projectState === 'loading') return;
  checking++;
  workspace.inert = true;
  await verifyProject(data.projectId);
  checking--;
  if (!stopped && !checking && nav.dataset.projectState !== 'loading') {
    byId('project').textContent = data.name;
    workspace.hidden = false;
    workspace.inert = saving;
  }
}
function navigationChanged() {
  const { projectState, activeProjectId } = nav.dataset;
  if (stopped) {
    // 停止後は読み直さない。案件の再確認が終わったら、共通ナビが理由を示せるようにする。
    if (projectState === 'ready') nav.selectionReady = Promise.resolve();
    return;
  }
  if (projectState === 'loading') {
    workspace.inert = true;
    workspace.hidden = true;
    byId('project').textContent = '';
    return;
  }
  if (projectState && projectState !== 'ready') {
    stop(new Error('プロジェクトの切り替え中または確認失敗のため操作を停止しました。'));
    return;
  }
  if (data && activeProjectId !== data.projectId) return mismatch();
  if (!started) {
    started = true;
    workspace.inert = false;
    nav.selectionReady = load().catch(stop);
  } else if (data) resume();
}
document.addEventListener('ach:project-state', navigationChanged);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') resume();
});
document.defaultView.addEventListener('focus', resume);
document.defaultView.addEventListener('pageshow', (event) => {
  if (event.persisted) resume();
});
function showError(error) {
  message.textContent = error.message;
  message.focus();
}
function stop(error) {
  if (stopped) return;
  stopped = true;
  unmount?.();
  workspace.inert = true;
  pending.clear();
  workspace.hidden = true;
  workspace.replaceChildren();
  byId('project').textContent = '';
  byId('projects').hidden = !error.message.includes('プロジェクト');
  byId('reload').hidden = false;
  showError(error);
}
const encoder = new TextEncoder();
const jsonBytes = (value) => encoder.encode(JSON.stringify(value)).byteLength;
const maxUpdate = 32 * 1024 * 1024;

// 共通受信側と同じ形式で保存済みIDを照合する。旧形式のIDは加算しない。
function issued(id, type) {
  return (
    typeof id === 'string' &&
    id.startsWith(type + '-') &&
    /^[A-Z]+-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
  );
}

function requestLimit(input) {
  const base = 16 * 1024 * 1024;
  if (input.action === 'create') return base;
  if (input.action !== 'update') return 4096;
  const table = data.checklists.find((t) => t.id === input.checklistId);
  if (!table || !issued(table.id, 'CHECKLIST')) return base;
  const ids = new Set(table.items.map((item) => item.id));
  let limit = base + jsonBytes({ checklistId: table.id }) - 1 + (input.changes ? 2 : 0);
  for (const { id } of input.changes ?? input.items) {
    if (id === undefined) continue;
    if (!issued(id, 'ITEM') || !ids.delete(id)) return base;
    limit += jsonBytes({ id }) - 1;
  }
  return Math.min(limit, maxUpdate);
}

function checkGrowth({ title, purpose }, items) {
  const create = {
    action: 'create',
    projectId: data.projectId,
    title: title.trim(),
    purpose,
    items: items.map(({ text }) => ({ text: text.trim() })),
  };
  if (jsonBytes(create) + 65 + 49 * items.length > maxUpdate)
    throw new Error(
      '全項目の再編集に32 MiBを超えるため保存できません。項目を複数の表に分けて保存してください。下書きを保持しています。',
    );
}

async function submit(input, afterSave, growingItems) {
  if (workspace.inert || workspace.hidden || invalidTask) return;
  if (input.action === 'select' && (!input.targetHash || !input.checklistId)) return;
  if (
    input.action !== 'record' &&
    !discard(input.action !== 'update' && input.action !== 'create', true)
  )
    return;
  saving = true;
  workspace.inert = true;
  message.textContent = '';
  let sent = false;
  let saved = false;
  try {
    const body = JSON.stringify({ ...input, projectId: data.projectId });
    const bytes = encoder.encode(body).byteLength;
    const limit = requestLimit(input);
    if (bytes > limit)
      throw new Error(
        '送信内容が上限の' +
          limit +
          'バイトを超えています（' +
          bytes +
          'バイト）。下書きを保持しています。入力を短くするか、変更を分けて保存してください。',
      );
    if (input.action === 'create') checkGrowth(input, input.items);
    if (growingItems) checkGrowth(input, growingItems);
    if (!(await verifyProject(data.projectId)) || stopped) return;
    sent = true;
    const result = await api(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(input.action === 'create'
          ? { 'X-Registration-Id': globalThis.crypto.randomUUID() }
          : {}),
      },
      body,
    });
    if (stopped) return;
    saved = true;
    if (['create', 'update'].includes(input.action))
      byId('editor').dispatchEvent(new document.defaultView.Event('ach:saved', { bubbles: true }));
    // 他の項目に入力途中の内容があるため、判定の保存ではフォームを作り直さない。
    if (input.action === 'record') {
      if (!(await verifyProject(data.projectId)) || stopped) return;
      const run = data.inspections.find((x) => x.id === input.inspectionId);
      Object.assign(
        run.items.find((x) => x.id === input.itemId),
        input,
      );
      run.signoffs = result.signoffs;
      data.lateFailures = result.lateFailures;
    } else
      await load(
        input.action === 'create' ? result.id : input.action === 'assign' ? undefined : table.value,
      );
    if (stopped) return;
    if (!invalidTask && input.action !== 'record') {
      message.textContent = '保存しました。';
      showGeneration(message, result.taskGeneration, data.projectId);
    }
  } catch (error) {
    if (stopped) return;
    if (error.status === 403 || /プロジェクト|作業対象が変わり/.test(error.message))
      return stop(error);
    if (saved || (sent && !error.status) || /(対象|観点表|設計資料)が変更/.test(error.message)) {
      byId('reload').hidden = false;
      byId('message').textContent =
        error.message +
        (saved ? ' 保存済みです。' : '') +
        ' 再読込して保存結果を確認してください。';
      message.focus();
      return;
    }
    showError(
      error.status === 413
        ? new Error('サーバーの容量上限を超えました。下書きを保持しています。')
        : error,
    );
  }
  saving = false;
  workspace.inert = checking > 0;
  if (saved) afterSave?.();
}
purpose.onchange = () => {
  if (discard(true, true)) render();
  else purpose.value = selectedPurpose;
};
table.onchange = () => {
  if (discard(true, false)) edit();
  else table.value = selectedTable;
};
byId('add').onclick = () => {
  edited = true;
  byId('items-fold').open = true;
  addRow().focus();
};
byId('editor').onsubmit = (e) => {
  e.preventDefault();
  const items = Array.from(document.querySelectorAll('#items textarea'), (input) => ({
    id: input.dataset.id,
    text: input.value,
  }));
  if (!items.length) return showError(new Error('観点を1項目以上追加してください。'));
  const fields = { purpose: purpose.value, title: byId('title').value };
  if (!table.value) return submit({ action: 'create', ...fields, items });
  const original = data.checklists.find((x) => x.id === table.value).items;
  // textarea は CRLF と CR も LF で返す。比較時だけ揃え、未編集の本文は送らない。
  const previous = new Map(original.map((item) => [item.id, item.text.replace(/\r\n?/g, '\n')]));
  const changes = items.filter((item) => !item.id || previous.get(item.id) !== item.text);
  const kept = new Set(items.map((item) => item.id));
  for (const { id } of original) if (!kept.has(id)) changes.push({ id, remove: true });
  let growingItems;
  if (items.length > original.length) {
    // 未変更の行は保存済みの改行コードで再編集容量を見積もる。
    const edits = new Map(changes.map((row) => [row.id, row]));
    growingItems = original
      .filter((row) => kept.has(row.id))
      .map((row) => edits.get(row.id) ?? row)
      .concat(items.filter((row) => !row.id));
  }
  submit(
    { action: 'update', ...fields, checklistId: table.value, changes },
    undefined,
    growingItems,
  );
};
byId('remove').onclick = () => {
  if (confirm('この表を削除しますか？ 確認記録は残ります。'))
    submit({ action: 'delete', checklistId: table.value });
};
byId('start').onclick = () =>
  submit(
    {
      action: 'select',
      purpose: purpose.value,
      checklistId: table.value,
      targetId: target.value,
      targetHash: data.targets.find((x) => x.id === target.value)?.hash,
    },
    () => {
      if (document.body.dataset.view === 'check')
        document.dispatchEvent(new document.defaultView.CustomEvent('ach:workflow',{detail:'history'}));
      byId('history-fold').open = true;
      byId('history').querySelector('summary')?.focus();
    },
  );
navigationChanged();
