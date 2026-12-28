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
byId('home').href = '/' + location.hash;

function addRow(item = {}) {
  const row = element('p');
  const label = element('label', '観点 ');
  const input = element('input');
  input.required = true;
  input.value = item.text ?? '';
  if (item.id) input.dataset.id = item.id;
  label.append(input);
  const remove = element('button', '項目を削除');
  remove.type = 'button';
  remove.onclick = () => row.remove();
  row.append(label, remove);
  byId('items').append(row);
}
function edit() {
  const selected = data.checklists.find((x) => x.id === table.value);
  byId('title').value = selected?.title ?? '';
  byId('items').replaceChildren();
  for (const item of selected?.items ?? [{}]) addRow(item);
  byId('remove').disabled = !selected;
  byId('start').disabled = !selected || !target.value;
}

function resultForm(run, item) {
  const form = element('form');
  const status = element('select');
  status.append(option('pending', '未確認'), option('pass', '適合'), option('fail', '不適合'));
  status.value = item.status;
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
    status.disabled = location.disabled = reason.disabled = true;
  } else {
    form.append(element('button', '結果を保存'));
    form.onsubmit = (e) => {
      e.preventDefault();
      submit({
        action: 'record',
        inspectionId: run.id,
        itemId: item.id,
        status: status.value,
        location: location.value,
        reason: reason.value,
      });
    };
  }
  return form;
}

function render(id) {
  const tables = data.checklists.filter((x) => x.purpose === purpose.value);
  table.replaceChildren(option('', '新規作成'), ...tables.map((x) => option(x.id, x.title)));
  if (tables.some((x) => x.id === id)) table.value = id;
  edit();
  const history = byId('history');
  history.replaceChildren();
  for (const run of data.inspections.filter((x) => x.purpose === purpose.value).reverse()) {
    const section = element('section');
    section.append(
      element('h2', run.title + ' · ' + run.targetTitle),
      element('p', run.targetId + ' / ' + run.id),
    );
    if (run.needsReview)
      section.append(element('strong', '再確認が必要です。以前の記録を表示しています。'));
    for (const item of run.items) section.append(resultForm(run, item));
    history.append(section);
  }
  if (!history.children.length) history.textContent = 'この用途の記録はありません。';
}
async function load(id) {
  const next = await api(endpoint);
  if (data && data.projectId !== next.projectId)
    throw new Error('作業対象が変わりました。');
  data = next;
  byId('project').textContent = data.name;
  const previous = target.value;
  target.replaceChildren(...data.targets.map((x) => option(x.id, x.title + ' · ' + x.id)));
  if (data.targets.some((x) => x.id === previous)) target.value = previous;
  if (!data.targets.length) target.append(option('', '対象が登録されていません'));
  render(id);
  byId('workspace').hidden = false;
}
function showError(error) {
  byId('message').textContent = error.message;
}
async function submit(input) {
  const workspace = byId('workspace');
  if (workspace.inert) return;
  workspace.inert = true;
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
    byId('message').textContent = '保存しました。';
  } catch (error) {
    if (saved || (sent && !error.status)) {
      byId('message').textContent =
        error.message + (saved ? ' 保存済みです。' : '') + ' 再読込して保存結果を確認してください。';
      return;
    }
    showError(error);
  }
  workspace.inert = false;
}
purpose.onchange = () => render();
table.onchange = edit;
byId('add').onclick = () => addRow();
byId('editor').onsubmit = (e) => {
  e.preventDefault();
  const items = Array.from(document.querySelectorAll('#items input'), (input) => ({
    id: input.dataset.id,
    text: input.value,
  }));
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
  submit({
    action: 'select',
    purpose: purpose.value,
    checklistId: table.value,
    targetId: target.value,
    targetHash: data.targets.find((x) => x.id === target.value).hash,
  });
load().catch(showError);
