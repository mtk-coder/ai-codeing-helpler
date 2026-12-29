import { api } from '/static/api/client.js';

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
const purpose = byId('purpose'),
  table = byId('table'),
  target = byId('target');
const endpoint = '/api/inspection';
let data;
let selectedPurpose;
let selectedTable;
let edited = false;
const pending = new Set();
byId('editor').oninput = () => {
  edited = true;
};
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
  byId('start').disabled = !table.value || !target.value;
  byId('hint').textContent = !target.value
    ? '対象がありません。タスクや設計資料などを登録してください。'
    : !table.value
      ? '観点表を選択するか、新しい表を保存してください。'
      : '保存した表の内容を新しい記録に複製します。編集中の変更は先に保存してください。';
}
target.onchange = startState;

function addRow(item = {}) {
  const row = element('p');
  row.className = 'item';
  const label = element('label', '観点 ');
  const input = element('input');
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
    row.remove();
    (next?.querySelector('input') ?? byId('add')).focus();
  };
  row.append(label, remove);
  byId('items').append(row);
  return input;
}
function edit() {
  selectedTable = table.value;
  edited = false;
  const selected = data.checklists.find((x) => x.id === table.value);
  byId('title').value = selected?.title ?? '';
  byId('items').replaceChildren();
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

function resultForm(run, item, progress) {
  const form = element('form');
  const status = element('select');
  status.append(option('', '未確認'), option('pass', '適合'), option('fail', '不適合'));
  status.value = item.status === 'pending' ? '' : item.status;
  form.append(element('h3', item.text));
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
          progress.textContent = counts(run);
          output.textContent = '保存しました。';
          button.focus();
        },
      );
    };
  }
  return form;
}

function render(id) {
  selectedPurpose = purpose.value;
  pending.clear();
  const tables = data.checklists.filter((x) => x.purpose === purpose.value);
  table.replaceChildren(
    option('', '新規作成'),
    ...tables.map((x) => option(x.id, x.title + ' · ' + x.items.length + '項目 · ' + x.id)),
  );
  table.value = tables.find((x) => x.id === id)?.id ?? tables[0]?.id ?? '';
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
    details.open = run === runs[0];
    const summary = element('summary', run.title + ' · ' + run.targetTitle);
    const progress = element('span', counts(run));
    progress.className = 'progress';
    summary.append(progress);
    details.append(summary, element('small', '対象 ' + run.targetId + ' / 記録 ' + run.id));
    if (run.needsReview) {
      details.append(element('strong', '対象の変更・削除により、この記録は読み取り専用です。'));
      if (
        tables.some((x) => x.id === run.checklistId) &&
        data.targets.some((x) => x.id === run.targetId)
      ) {
        const retry = element('button', '再確認用に表と対象を選択');
        retry.onclick = () => {
          if (!discard(true, false)) return;
          table.value = run.checklistId;
          target.value = run.targetId;
          edit();
          byId('hint').textContent =
            '現在の表と対象を選択しました。内容を確かめてから再確認を開始してください。';
          table.focus();
        };
        details.append(element('p', '判定は引き継がれません。'), retry);
      } else
        details.append(
          element('p', '同じ表または対象を選択できません。新しい組み合わせを選んでください。'),
        );
    }
    for (const item of run.items) details.append(resultForm(run, item, progress));
    section.append(details);
    history.append(section);
  }
}
async function load(id) {
  const next = await api(endpoint);
  if (data && data.projectId !== next.projectId) throw new Error('作業対象が変わりました。');
  data = next;
  checkProject();
  byId('project').textContent = data.name;
  const previous = target.value;
  target.replaceChildren(...data.targets.map((x) => option(x.id, x.title + ' · ' + x.id)));
  if (data.targets.some((x) => x.id === previous)) target.value = previous;
  if (!data.targets.length) target.append(option('', '対象が登録されていません'));
  render(id);
  workspace.hidden = false;
  message.textContent = '';
}
// ナビと観点表の取得の間に別タブで切り替わった場合も、異なる作業先を併記しない。
function checkProject() {
  const active = byId('app-project')?.dataset.active;
  if (data && active !== undefined && active !== data.projectId)
    throw new Error('プロジェクトが切り替わりました。再読み込みしてください。');
}
const observer = new document.defaultView.MutationObserver(() => {
  try {
    checkProject();
  } catch (error) {
    stop(error);
  }
});
observer.observe(byId('app-nav'), {
  subtree: true,
  attributes: true,
  attributeFilter: ['data-active'],
});
function showError(error) {
  message.textContent = error.message;
  message.focus();
}
function stop(error) {
  observer.disconnect();
  workspace.hidden = true;
  workspace.replaceChildren();
  byId('project').textContent = '';
  byId('projects').hidden = !error.message.includes('プロジェクト');
  byId('reload').hidden = false;
  showError(error);
}
async function submit(input, afterSave) {
  if (workspace.inert || workspace.hidden) return;
  if (
    input.action !== 'record' &&
    !discard(input.action !== 'update' && input.action !== 'create', true)
  )
    return;
  workspace.inert = true;
  message.textContent = '';
  let sent = false;
  let saved = false;
  try {
    const body = JSON.stringify({ ...input, projectId: data.projectId });
    const bytes = new TextEncoder().encode(body).byteLength;
    if (bytes > 4096)
      throw new Error(
        '送信内容が上限の4096バイトを超えています（' +
          bytes +
          'バイト）。入力を短くするか、変更を分けて保存してください。',
      );
    sent = true;
    const result = await api(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    saved = true;
    // 他の項目に入力途中の内容があるため、判定の保存ではフォームを作り直さない。
    if (input.action === 'record') {
      const run = data.inspections.find((x) => x.id === input.inspectionId);
      Object.assign(
        run.items.find((x) => x.id === input.itemId),
        input,
      );
    } else await load(input.action === 'create' ? result.id : table.value);
    if (input.action !== 'record') message.textContent = '保存しました。';
  } catch (error) {
    if (error.status === 403 || /プロジェクト|作業対象が変わり/.test(error.message))
      return stop(error);
    if (saved || (sent && !error.status) || /対象が変更/.test(error.message)) {
      byId('reload').hidden = false;
      byId('message').textContent =
        error.message +
        (saved ? ' 保存済みです。' : '') +
        ' 再読込して保存結果を確認してください。';
      message.focus();
      return;
    }
    showError(error);
  }
  workspace.inert = false;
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
  addRow().focus();
};
byId('editor').onsubmit = (e) => {
  e.preventDefault();
  const items = Array.from(document.querySelectorAll('#items input'), (input) => ({
    id: input.dataset.id,
    text: input.value,
  }));
  if (!items.length) return showError(new Error('観点を1項目以上追加してください。'));
  const fields = { purpose: purpose.value, title: byId('title').value };
  if (!table.value) return submit({ action: 'create', ...fields, items });
  const original = data.checklists.find((x) => x.id === table.value).items;
  const previous = new Map(original.map((item) => [item.id, item.text]));
  const changes = items.filter((item) => !item.id || previous.get(item.id) !== item.text);
  const kept = new Set(items.map((item) => item.id));
  for (const { id } of original) if (!kept.has(id)) changes.push({ id, remove: true });
  submit({ action: 'update', ...fields, checklistId: table.value, changes });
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
      targetHash: data.targets.find((x) => x.id === target.value).hash,
    },
    () => byId('history').querySelector('summary')?.focus(),
  );
load().catch(stop);
