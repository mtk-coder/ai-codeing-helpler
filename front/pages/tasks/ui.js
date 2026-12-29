import { api } from '/static/api/client.js';
import { el } from '/static/utils/dom.js';

const $ = (id) => document.getElementById(id);
const statuses = {
  pending: '未着手',
  in_progress: '作業中',
  awaiting_approval: '承認待ち',
  done: '完了',
};
const option = (value, label) => Object.assign(el('option', label), { value });
for (const [key, label] of Object.entries(statuses)) $('status').append(option(key, label));
$('projects').href = '/projects' + location.hash;

let projectId,
  planId,
  selected,
  tasks = [];
let busy = false,
  dirty = false,
  edited = false;
const discard = () => !dirty || confirm('保存していない入力を破棄しますか？');
function notify(text, error = false) {
  $('message').classList.toggle('error', error);
  $('message').textContent = text;
}
async function run(operation) {
  if (busy || (!$('recovery').hidden && operation !== recover)) return;
  busy = true;
  $('workspace').inert = true;
  $('refresh').disabled = true;
  notify('読み込み中…');
  let focus;
  try {
    focus = await operation();
  } catch (error) {
    notify(error.message, true);
    focus = 'message';
  } finally {
    busy = false;
    $('workspace').inert = !$('recovery').hidden;
    $('refresh').disabled = false;
    if (focus) $(focus).focus();
  }
}

function showNotes(notes, paused) {
  $('record').hidden = !notes;
  if (!notes) return;
  $('checkpoint').textContent = paused ? '中断中' : '再開時の記録';
  $('resume').hidden = !paused;
  $('notes').replaceChildren();
  for (const [label, items] of [
    ['確認済みの項目', notes.checked],
    ['残作業', notes.remaining],
  ]) {
    const list = el('ul');
    for (const text of items) list.append(el('li', text));
    $('notes').append(el('strong', label), items.length ? list : el('p', 'なし'));
  }
}
function edit(task, resumed) {
  selected = task;
  dirty = edited = false;
  for (const button of $('list').children)
    button.setAttribute('aria-current', String(button.value === task?.id));
  $('heading').textContent = task ? 'タスク編集' : '新規タスク';
  $('identity').textContent = task
    ? [task.id, task.stepId, ...task.specIds].filter(Boolean).join(' ・ ')
    : '';
  $('title').value = task?.title ?? '';
  $('state').hidden = !task;
  $('status').value = task?.status ?? 'pending';
  $('status').disabled = !!task?.checkpoint;
  $('remove').hidden = !task;
  $('dependencies').replaceChildren();
  for (const other of tasks) {
    if (other === task) continue;
    const box = Object.assign(el('input'), {
      type: 'checkbox',
      value: other.id,
      checked: task?.dependsOn.includes(other.id) ?? false,
    });
    const label = el('label');
    label.append(box, ' ' + other.title + '（' + statuses[other.status] + '） ' + other.id);
    $('dependencies').append(label);
  }
  if (!$('dependencies').childElementCount)
    $('dependencies').textContent = '選択できるタスクはありません。';
  $('pause').reset();
  $('pause').hidden = task?.status !== 'in_progress' || !!task.checkpoint;
  showNotes(task?.checkpoint ?? resumed, !!task?.checkpoint);
}
function choose(task) {
  if (busy || !$('recovery').hidden || !discard()) return;
  notify('');
  edit(task);
  $(task ? 'heading' : 'title').focus();
}
function render(data, id) {
  tasks = data.tasks;
  $('summary').textContent =
    '完了 ' + data.counts.done + ' / ' + data.total + ' 件（' + data.percent + '%）';
  document.querySelector('#content progress').value = data.percent;
  $('counts').textContent =
    Object.entries(statuses)
      .map(([key, label]) => label + ' ' + data.counts[key])
      .join('　') +
    '　中断中 ' +
    data.resume.length;
  const names = new Map(tasks.map((t) => [t.id, t.title]));
  $('list').replaceChildren();
  for (const task of tasks) {
    const button = el('button');
    button.value = task.id;
    button.append(
      el('small', task.id),
      el('strong', task.title),
      el('span', task.checkpoint ? '中断中' : statuses[task.status], task.status),
    );
    if (task.blockedBy.length)
      button.append(
        el(
          'span',
          '完了待ち：' + task.blockedBy.map((key) => names.get(key)).join('、'),
          'blocked',
        ),
      );
    button.onclick = () => choose(task);
    $('list').append(button);
  }
  if (!tasks.length)
    $('list').textContent = 'タスクはありません。工程から生成するか、新規作成してください。';
  edit(tasks.find((t) => t.id === id) ?? tasks.find((t) => t.checkpoint) ?? tasks[0], data.resumed);
  $('content').hidden = false;
}

// 別タブからの切替も考慮し、送信前と結果表示前の両方で照合する。
async function current() {
  const { activeProjectId } = await api('/api/projects');
  const selector = $('app-project');
  if (activeProjectId === projectId && (!selector?.dataset.active || selector.value === projectId))
    return true;
  $('workspace').hidden = true;
  $('recovery').hidden = true;
  $('project').textContent = '';
  notify('プロジェクトが切り替わりました。再読込してください。', true);
  return false;
}
function readTasks() {
  const query = new URLSearchParams({ projectId, planId });
  return api('/api/tasks?' + query);
}
async function loadTasks() {
  $('content').hidden = true;
  planId = $('plan').value;
  const result = await readTasks();
  if (!(await current())) return 'message';
  render(result);
  notify('');
}
async function load() {
  $('workspace').hidden = $('content').hidden = $('projects').hidden = true;
  $('project').textContent = '';
  const { projects, activeProjectId } = await api('/api/projects');
  const project = projects.find((p) => p.id === activeProjectId);
  if (!project) {
    $('projects').hidden = false;
    notify('プロジェクトが選択されていません。');
    return;
  }
  projectId = project.id;
  $('project').textContent = project.name;
  const { plans } = await api('/api/design?' + new URLSearchParams({ projectId }));
  if (!plans.length) {
    notify('実装計画がありません。先に設計資料から計画を作成してください。');
    return;
  }
  $('plan').replaceChildren(...plans.map((p) => option(p.id, p.title + ' ・ ' + p.id)));
  $('workspace').hidden = false;
  return loadTasks();
}

// POST の応答がなくても保存済みの可能性がある。再試行は同じ計画の読取だけに限定する。
async function recover() {
  $('workspace').hidden = true;
  $('recovery').hidden = false;
  $('retry').disabled = true;
  $('confirm-result').hidden = true;
  $('latest').replaceChildren();
  notify('保存結果が不明です。再送せずに一覧を再取得しています。', true);
  try {
    const data = await readTasks();
    if (!(await current())) return 'message';
    const known = new Set(tasks.map((task) => task.id));
    for (const task of data.tasks) {
      const prefix = known.has(task.id) ? '' : '一覧に追加：';
      $('latest').append(
        el('li', prefix + [task.title, task.id, statuses[task.status]].join(' ・ ')),
      );
    }
    if (!data.tasks.length) $('latest').append(el('li', 'タスクはありません。'));
    $('confirm-result').hidden = false;
    $('confirm-result').onclick = () => {
      if (busy || $('confirm-result').hidden) return;
      render(data, selected?.id);
      $('recovery').hidden = true;
      $('workspace').hidden = $('workspace').inert = false;
      notify('一覧を反映しました。必要な場合だけ改めて操作してください。');
      $('message').focus();
    };
    notify('保存結果が不明です。再取得した一覧のタスク名と ID を確認してください。', true);
  } catch {
    notify(
      '保存結果が不明です。一覧の取得に失敗しました。「一覧を再取得」で保存結果を確認してください。',
      true,
    );
  } finally {
    $('retry').disabled = false;
  }
  return 'message';
}
$('retry').onclick = () => run(recover);

function save(action, fields = {}, message = '保存しました。') {
  const taskId = selected?.id;
  const body = JSON.stringify({ projectId, planId, action, ...fields });
  run(async () => {
    if (!(await current())) return 'message';
    let result;
    try {
      result = await api('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      if (!(await current())) return 'message';
      render(result, action === 'create' ? result.tasks.at(-1).id : taskId);
    } catch (error) {
      if (!result && error.status >= 400 && error.status < 500) throw error;
      $('target').textContent = [
        $('plan').selectedOptions[0].textContent,
        fields.title ?? selected?.title,
        fields.taskId,
      ]
        .filter(Boolean)
        .join(' ・ ');
      return recover();
    }
    notify(message);
    return action === 'resume' || action === 'pause' ? 'checkpoint' : 'message';
  });
}
$('checkpoint').tabIndex = -1;
$('refresh').onclick = () => {
  if (discard()) location.reload();
};
$('generate').onclick = () => {
  if (discard()) save('generate', {}, '工程を反映しました。');
};
$('add').onclick = () => choose();
$('plan').onchange = () => {
  if (!discard()) {
    $('plan').value = planId;
    return;
  }
  run(loadTasks);
};
$('edit').oninput = () => {
  dirty = edited = true;
};
$('pause').oninput = () => {
  dirty = true;
};
$('edit').onsubmit = (event) => {
  event.preventDefault();
  const title = $('title').value.trim();
  if (!title) {
    notify('タスク名を入力してください。', true);
    $('title').focus();
    return;
  }
  const dependsOn = Array.from($('dependencies').querySelectorAll(':checked'), (box) => box.value);
  if (!selected) return save('create', { title, dependsOn });
  const fields = { taskId: selected.id };
  if (title !== selected.title) fields.title = title;
  if (JSON.stringify(dependsOn) !== JSON.stringify(selected.dependsOn))
    fields.dependsOn = dependsOn;
  if ($('status').value !== selected.status) fields.status = $('status').value;
  if (($('checked').value || $('remaining').value) && !discard()) return;
  save('update', fields);
};
$('remove').onclick = () => {
  if (confirm(selected.title + ' を削除しますか？'))
    save('delete', { taskId: selected.id }, '削除しました。');
};
const lines = (id) =>
  $(id)
    .value.split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
$('pause').onsubmit = (event) => {
  event.preventDefault();
  if (edited && !confirm('タスクの未保存の変更を破棄し、中断記録だけを保存しますか？')) return;
  save(
    'pause',
    { taskId: selected.id, checked: lines('checked'), remaining: lines('remaining') },
    '中断記録を保存しました。',
  );
};
$('resume').onclick = () => {
  if (discard()) save('resume', { taskId: selected.id }, '作業を再開しました。');
};
run(load);
