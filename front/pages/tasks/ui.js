import { api } from '/static/api/client.js';
import { buttonRow, el } from '/static/utils/dom.js';
import { bindFold, createFold, savedFold } from '/static/shared/fold.js';
import {
  stateOf,
  statusBadge,
  tabListTitle,
  tabOf,
  taskStates,
  taskStatuses as statuses,
  taskTabBar,
  taskTabs,
} from '/static/shared/task-status.js';
import { branchPanel } from './branches.js';

const $ = (id) => document.getElementById(id);
const option = (value, label) => Object.assign(el('option', label), { value });
for (const [key, label] of Object.entries(statuses)) $('status').append(option(key, label));
$('projects').href = '/projects' + location.hash;
$('design').href = '/design?view=plans' + location.hash;

let projectId,
  planId,
  selected,
  tasks = [];
let busy = false,
  dirty = false,
  edited = false;
const discard = () => !dirty || confirm('保存していない入力を破棄しますか？');
const nav = $('app-nav').dataset;
const target = new URLSearchParams(location.search);
let automatic = new Map();
let revision = 0,
  verified = false,
  resyncRequested = false,
  displayed,
  pending;

// 完了側の行も一覧に残して隠す。共通ナビとブランチの選択は、表示中のタブに関係なく行を参照する。
let tab = 'active';
const tabs = taskTabBar($('task-tabs'), $('task-panel'), showTab);
const foldName = () => 'tasks-' + tab;
bindFold($('list-fold'), foldName);
bindFold($('dependency-box'), 'tasks-dependencies', false);
bindFold($('checklist-fold'), 'tasks-checklists');
// reveal は、リンクや操作で指定したタスクを見せるときに使う。閉じた一覧も開く。
function showTab(next = tab, reveal = false) {
  const changed = tab !== next;
  tab = next;
  if (changed) $('list-fold').open = savedFold(foldName());
  if (reveal) $('list-fold').open = true;
  const counts = { active: 0, done: 0 };
  for (const task of tasks) counts[tabOf(stateOf(task))]++;
  for (const row of $('list').querySelectorAll(':scope > [data-task-status]'))
    row.hidden = tabOf(row.dataset.taskStatus) !== tab;
  $('list').querySelector('#list-empty')?.remove();
  if (!counts[tab]) {
    const other = tab === 'done' ? 'active' : 'done';
    const empty = el(
      'p',
      !tasks.length
        ? 'タスクはありません。工程から生成するか、新規作成してください。'
        : '「' + taskTabs[tab] + '」のタスクはありません。「' + taskTabs[other] + '」タブに' + counts[other] + '件あります。',
    );
    empty.id = 'list-empty';
    $('list').append(empty);
  }
  tabs.update(tab, counts);
  $('list-name').replaceChildren(tabListTitle(taskTabs[tab]));
  showElsewhere();
}
// 編集中のタスクが隠れたタブにあるときは、どこにあるかを示す。
function showElsewhere() {
  const home = selected && tabOf(stateOf(selected));
  const shown = tasks.filter((task) => tabOf(stateOf(task)) === tab);
  const approvals = shown.filter((task) => task.status === 'awaiting_approval').length;
  const blocked = shown.filter((task) => task.blockedBy.length).length;
  $('list-note').replaceChildren(
    [home === tab && '編集中 1件', approvals && '承認待ち ' + approvals + '件']
      .filter(Boolean)
      .join('・'),
    ...(blocked ? [' ', el('span', '完了待ち ' + blocked + '件', 'blocked')] : []),
  );
  $('elsewhere').hidden = !home || home === tab;
  $('elsewhere').replaceChildren();
  if ($('elsewhere').hidden) return;
  const show = el('button', '「' + taskTabs[home] + '」タブを表示');
  show.type = 'button';
  show.onclick = () => {
    showTab(home, true);
    $('list').querySelector('button[aria-current=true]')?.focus();
  };
  $('elsewhere').append(
    '編集中の「' + selected.title + '」は「' + taskTabs[home] + '」タブにあります。 ',
    show,
  );
}

function matches() {
  return nav.projectState === 'ready' && nav.activeProjectId === projectId;
}
const branches = branchPanel();
function stop(message) {
  $('phase-gate').hidden = true;
  $('phase-results').replaceChildren();
  branches.reset();
  // 切替前の非同期処理が finally まで進んでも操作を再開させない。
  revision++;
  verified = busy = false;
  $('workspace').hidden = $('workspace').inert = true;
  $('recovery').hidden = $('projects').hidden = $('design').hidden = true;
  clearGuidance();
  $('refresh').disabled = false;
  $('project').textContent = '';
  notify(message, true);
}
function mismatch() {
  stop('プロジェクトが切り替わりました。再同期できない場合は再読込してください。');
  if (!resyncRequested) {
    resyncRequested = true;
    document.dispatchEvent(new document.defaultView.Event('ach:project-resync'));
  }
}
function sync() {
  stop(
    nav.projectState === 'error'
      ? 'プロジェクトを確認できません。再読込してください。'
      : 'プロジェクトを確認中…',
  );
  if (nav.projectState !== 'ready') return;
  projectId = nav.activeProjectId;
  $('app-nav').selectionReady = run(load);
}
function notify(text, error = false) {
  $('message').classList.toggle('error', error);
  $('message').textContent = text;
}
async function run(operation) {
  if (busy || !matches() || (operation !== load && !verified)) return;
  if (!$('recovery').hidden && ![recover, confirmResult, recheck].includes(operation)) return;
  const version = revision;
  busy = true;
  $('phase-gate').inert = true;
  if (operation !== recheck) $('phase-results').replaceChildren();
  $('workspace').inert = true;
  $('recovery').inert = true;
  $('refresh').disabled = true;
  if (operation !== recheck) notify('読み込み中…');
  let focus;
  try {
    focus = await operation(version);
  } catch (error) {
    if (version === revision) notify(error.message, true);
    focus = 'message';
  } finally {
    if (version === revision) {
      busy = false;
      $('phase-gate').inert = !verified;
      $('workspace').inert = !verified || !$('recovery').hidden;
      $('recovery').inert = false;
      $('refresh').disabled = false;
      if (focus) $(focus).focus();
    }
  }
}

function showNotes(notes, paused) {
  $('record').hidden = !notes;
  if (!notes) return;
  $('checkpoint').textContent = paused ? '中断中' : '再開時の記録';
  $('resume').hidden = !paused;
  $('notes').replaceChildren();
  for (const [key, label, items] of [
    ['checked', '確認済みの項目', notes.checked],
    ['remaining', '残作業', notes.remaining],
  ]) {
    const list = el('ul');
    for (const text of items) list.append(el('li', text));
    const fold = createFold('tasks-notes-' + key, label, { heading: 'strong' });
    fold.count.textContent = items.length + '件';
    fold.element.append(items.length ? list : el('p', 'なし'));
    $('notes').append(fold.element);
  }
}
const purposes = {
  implementation: '実装',
  review: 'レビュー',
  security: 'セキュリティ',
  test: 'テスト',
};
const sources = { manual: '手動指定', auto: '自動選択', missing: '未設定' };
let guidanceVersion = 0;

function clearGuidance() {
  guidanceVersion++;
  $('rules').textContent = '';
  $('checklists').replaceChildren();
  $('checklist-count').textContent = $('checklist-note').textContent = '';
  $('implement').hidden = true;
  $('implement').removeAttribute('href');
}
// タスク固有のリンクには照合済みの宛先が入っている。単独表示でも離脱確認を一度だけ行う。
function follow(event) {
  event.stopPropagation();
  if (!document.dispatchEvent(new document.defaultView.CustomEvent('ach:before-leave', {
    cancelable: true, detail: 'navigate',
  }))) event.preventDefault();
}
$('implement').onclick = follow;

document.addEventListener('ach:before-leave', (event) => {
  if (pending) {
    event.preventDefault();
    notify('保存結果を確認してから移動してください。', true);
    return;
  }
  if (event.detail === 'navigate' && $('implement').hasAttribute('href') &&
      (busy || !verified || !matches() || !$('recovery').hidden)) {
    event.preventDefault();
    return;
  }
  if (!discard() || !branches.discard()) event.preventDefault();
});

function showChecklists(taskId, rows) {
  const list = $('checklists');
  list.replaceChildren();
  let attention = 0;
  for (const [purpose, label] of Object.entries(purposes)) {
    const row = rows.find((item) => item?.taskId === taskId && item.purpose === purpose);
    const group = el('div');
    list.append(group);
    if (
      !row ||
      !Object.hasOwn(sources, row.source) ||
      !row.reason ||
      (row.source !== 'missing' && (!row.title || !row.checklistId))
    ) {
      group.append(el('strong', label + '：判定結果を確認できません。'));
      attention++;
      continue;
    }
    const missing = row.source === 'missing';
    if (missing) attention++;
    const title = missing ? '' : ' ・ ' + row.title;
    group.append(
      el('strong', label + '：' + sources[row.source] + title, missing ? 'blocked' : ''),
      el('p', (missing ? '要確認：' : '') + row.reason, 'hint'),
    );
    // 応答中の URL に認証情報を付けず、許可したパスと引数だけで組み立てる。
    const link = el('a', label + '観点表を' + (missing ? '設定する' : '見直す'));
    link.href = '/inspection?' + new URLSearchParams({ taskId, purpose, projectId, view: 'tables' }) + location.hash;
    link.onclick = follow;
    group.append(link);
  }
  $('checklist-count').textContent = Object.keys(purposes).length + '件';
  $('checklist-note').textContent = attention ? '要確認 ' + attention + '件' : '';
}

async function showRules(taskId, version) {
  const node = $('rules');
  node.textContent = '規約を確認中…';
  try {
    const data = await api('/api/ai-rules', { cache: 'no-store' });
    if (version !== guidanceVersion || !matches()) return;
    const task = data.tasks.find((row) => row.id === taskId);
    if (data.projectId !== projectId || !Array.isArray(task?.ruleIds)) throw new Error();
    const names = data.rules.map((rule) => rule.title + '（' + rule.id + '）');
    if (task.ruleSource === 'none') {
      node.textContent =
        '要確認：規約は未指定です。' +
        (names.length ? '案件内の候補：' + names.join('、') : '規約を登録してください。');
    } else {
      const selected = task.ruleIds.map((id) => {
        const rule = data.rules.find((row) => row.id === id);
        return rule ? rule.title + '（' + id + '）' : '要確認：参照先なし';
      });
      node.textContent =
        '適用規約（' +
        (task.ruleSource === 'task' ? 'タスク指定' : '案件の既定') +
        '）：' +
        (selected.join('、') || 'なし');
    }
    const link = el('a', '規約を確認する');
    link.href = '/ai-rules.html' + location.hash;
    link.onclick = follow;
    node.append(' ', link);
  } catch {
    if (version === guidanceVersion && matches())
      node.textContent = '要確認：規約を取得できません。';
  }
}

async function guidance(task) {
  clearGuidance();
  const list = $('checklists');
  if (!task) {
    list.textContent = 'タスク名を入力して保存すると、用途ごとの観点表と選択理由を確認できます。';
    return;
  }
  const taskId = task.id;
  $('implement').href = '/review?' + new URLSearchParams({ view:'impact', projectId, planId, taskId }) + location.hash;
  $('implement').hidden = false;
  list.textContent = '観点表を確認中…';
  const version = guidanceVersion;
  if (task.origin) showRules(taskId, version);
  try {
    const data = await api('/api/inspection?' + new URLSearchParams({ projectId }), {
      cache: 'no-store',
    });
    if (version !== guidanceVersion || !matches()) return;
    if (data.projectId !== projectId) {
      list.textContent = '観点表のプロジェクトを確認できません。再読込してください。';
      $('checklist-note').textContent = '確認できません';
      return;
    }
    if (!Array.isArray(data.taskChecklists)) {
      list.textContent = '観点表の判定結果がありません。サーバーの対応状況を確認してください。';
      $('checklist-note').textContent = '確認できません';
      return;
    }
    showChecklists(taskId, data.taskChecklists);
  } catch {
    if (version === guidanceVersion && matches()) {
      list.textContent = '観点表を取得できませんでした。入力を保存してから再読込してください。';
      $('checklist-note').textContent = '取得できません';
    }
  }
}

function edit(task, resumed) {
  selected = task;
  dirty = edited = false;
  for (const button of $('list').querySelectorAll('button'))
    button.setAttribute('aria-current', String(button.value === task?.id));
  $('heading').textContent = task ? 'タスク編集' : '新規タスク';
  $('identity').textContent = task
    ? [task.id, task.stepId, ...task.specIds].filter(Boolean).join(' ・ ')
    : '';
  $('title').value = task?.title ?? '';
  $('description').value = task?.description ?? '';
  $('origin').textContent = task?.origin
    ? '生成時の仕様 ' +
      task.specIds.join('、') +
      ' ・ ' +
      task.origin.line +
      '行目：' +
      task.origin.excerpt +
      (automatic.get(planId)?.review
        ? ' ・ 要確認：仕様が改訂されています。生成時の内容と照合してください。'
        : '')
    : '';
  $('state').hidden = !task;
  $('status').value = task?.status ?? 'pending';
  $('status').dataset.taskStatus = $('status').value;
  $('status').disabled = !!task?.checkpoint;
  $('remove').hidden = !task;
  $('dependencies').replaceChildren();
  for (const other of tasks) {
    if (other === task || other.status === 'done') continue;
    const box = Object.assign(el('input'), {
      type: 'checkbox',
      value: other.id,
      checked: task?.dependsOn.includes(other.id) ?? false,
    });
    const label = el('label');
    label.append(box, el('span', other.title + ' ' + other.id), statusBadge(stateOf(other)));
    $('dependencies').append(label);
  }
  if (!$('dependencies').childElementCount)
    $('dependencies').textContent = '選択できるタスクはありません。';
  countDependencies();
  $('pause').reset();
  $('pause').hidden = task?.status !== 'in_progress' || !!task.checkpoint;
  showNotes(task?.checkpoint ?? resumed, !!task?.checkpoint);
  guidance(task);
  showElsewhere();
}
// 完了済みの先行タスクは候補に出さないため、保存で消さないように別に扱う。
const finishedDependencies = () =>
  tasks.filter((task) => task.status === 'done' && selected?.dependsOn.includes(task.id));
function countDependencies() {
  const rows = finishedDependencies();
  const finished = rows.length;
  $('dependency-count').textContent =
    '選択 ' + $('dependencies').querySelectorAll(':checked').length + '件';
  $('dependency-done').textContent = finished ? '完了済みの先行タスク ' + finished + '件' : '';
  $('dependency-done').hidden = $('dependency-kept').hidden = !finished;
  $('dependency-finished').replaceChildren(
    ...rows.map((task) => {
      const row = el('li');
      row.append(el('span', task.title + ' ' + task.id), statusBadge('done'));
      return row;
    }),
  );
}
// 保存済みの並びを保ち、追加した分だけを後ろに付ける。
function chosenDependencies() {
  const checked = Array.from(
    $('dependencies').querySelectorAll(':checked'),
    (box) => box.value,
  );
  const keep = new Set([...finishedDependencies().map((task) => task.id), ...checked]);
  const saved = (selected?.dependsOn ?? []).filter((id) => keep.has(id));
  return [...saved, ...checked.filter((id) => !saved.includes(id))];
}
function choose(task) {
  if (busy || !verified || !matches() || !$('recovery').hidden || !discard()) return;
  notify('');
  edit(task);
  // ブランチ側から選んだタスクが、隠れたタブにある場合も一覧で見えるようにする。
  if (task) showTab(tabOf(stateOf(task)), true);
  document.dispatchEvent(new document.defaultView.Event('ach:selection'));
  $(task ? 'heading' : 'title').focus();
}
function bindBranches(reopen) {
  const version = revision;
  branches.bind(
    {
      projectId,
      planId,
      tasks,
      active: () =>
        matches() &&
        revision === version &&
        displayed?.planId === planId &&
        ($('plan').value || null) === planId,
      current: () => current(version),
    },
    reopen,
  );
}
function render(data, id, reveal) {
  const same = displayed?.projectId === projectId && displayed?.planId === planId;
  const reopen = branches.open && same;
  branches.reset();
  displayed = { projectId, planId };
  tasks = data.tasks;
  bindBranches(reopen);
  $('summary').textContent =
    '完了 ' + data.counts.done + ' / ' + data.total + ' 件（' + data.percent + '%）';
  document.querySelector('#content progress').value = data.percent;
  const paused = data.resume.length;
  const counts = { ...data.counts, in_progress: data.counts.in_progress - paused, paused };
  $('counts').replaceChildren(
    ...[...Object.keys(statuses), 'paused'].map((key) =>
      statusBadge(key, taskStates[key] + ' ' + counts[key]),
    ),
  );
  const names = new Map(tasks.map((t) => [t.id, t.title]));
  $('list').replaceChildren();
  for (const [index, task] of tasks.entries()) {
    const button = el('button', task.title);
    button.value = task.id;
    const row = buttonRow(
      button,
      'task-detail-' + index,
      el('small', task.id),
      statusBadge(stateOf(task)),
    );
    row.dataset.taskStatus = stateOf(task);
    if (task.blockedBy.length)
      row.lastElementChild.append(
        el(
          'span',
          '完了待ち：' + task.blockedBy.map((key) => names.get(key)).join('、'),
          'blocked',
        ),
      );
    button.onclick = () => choose(task);
    $('list').append(row);
  }
  const target = tasks.find((t) => t.id === id);
  edit(
    target ??
      tasks.find((t) => t.checkpoint) ??
      tasks.find((t) => t.status !== 'done') ??
      tasks[0],
    data.resumed,
  );
  // 保存後は見ていたタブに留まる。リンクで指定したタスクと新規作成だけは、そのタブを開く。
  const show = Boolean(reveal && target);
  showTab(show ? tabOf(stateOf(target)) : same ? tab : 'active', show);
  $('content').hidden = false;
}

// 別タブからの切替も考慮し、送信前と結果表示前の両方で照合する。
async function current(version) {
  if (version !== revision) return;
  let data;
  try {
    data = await api('/api/projects', { cache: 'no-store' });
  } catch {
    if (version === revision) stop('プロジェクトを確認できません。再読込してください。');
    return;
  }
  if (version !== revision) return;
  if (!matches() || (data.activeProjectId ?? '') !== projectId) {
    mismatch();
    return;
  }
  resyncRequested = false;
  return data;
}
function readTasks() {
  const query = new URLSearchParams({ projectId, planId });
  return api('/api/tasks?' + query, { cache: 'no-store' });
}
async function loadTasks(version) {
  // 保存結果の再確認と既に表示中の計画を優先し、初回だけリンクの対象を復元する。
  const initial = !displayed && !pending;
  const query = new URLSearchParams(location.search);
  const requestedTask = initial && query.has('taskId') ? query.get('taskId') : null;
  if (initial) {
    const requestedPlan = query.get('planId');
    if (
      (query.has('projectId') && query.get('projectId') !== projectId) ||
      (requestedTask !== null && (!requestedTask || !requestedPlan || !query.has('projectId'))) ||
      ['projectId', 'planId', 'taskId'].some((key) => query.getAll(key).length > 1)
    ) {
      stop('リンク先の案件・計画・タスクを確認してください。');
      return;
    }
    if (requestedPlan !== null) {
      if (
        !requestedPlan ||
        !Array.from($('plan').options).some((item) => item.value === requestedPlan)
      ) {
        stop('リンク先の計画が見つかりません。');
        return;
      }
      $('plan').value = requestedPlan;
    }
  }
  clearGuidance();
  verified = false;
  $('content').hidden = true;
  planId = $('plan').value;
  $('generate').disabled = automatic.has(planId);
  const result = await readTasks();
  if (!(await current(version))) return;
  // 同じ対象へのフォーカス復帰では、一覧に変更がなければ未保存の入力も維持する。
  const unchanged =
    displayed?.projectId === projectId &&
    displayed.planId === planId &&
    JSON.stringify(tasks) === JSON.stringify(result.tasks);
  if (
    requestedTask !== null &&
    !result.tasks.some((task) => task.id === requestedTask && task.planId === planId)
  ) {
    stop('指定タスクがこの計画にありません。リンク先を確認してください。');
    return;
  }
  if (!unchanged)
    render(
      result,
      requestedTask ?? (displayed?.planId === planId ? selected?.id : undefined),
      requestedTask !== null,
    );
  else {
    if (!$('branch-open').onclick) bindBranches(false);
    guidance(selected);
  }
  $('content').hidden = false;
  verified = true;
  $('workspace').hidden = false;
  notify('');
}
async function load(version) {
  const data = await current(version);
  if (!data) return;
  const project = data.projects.find((p) => p.id === projectId);
  if (!projectId || !project) {
    $('projects').hidden = false;
    notify('プロジェクトが選択されていません。');
    return;
  }
  const { plans } = await api('/api/design?' + new URLSearchParams({ projectId }), {
    cache: 'no-store',
  });
  if (!(await current(version))) return;
  $('project').textContent = project.name;
  if (target.has('projectId') && target.get('projectId') !== projectId) {
    stop('リンク先のプロジェクトと一致しません。作業対象を確認してください。');
    $('projects').hidden = false;
    return;
  }
  $('phase-gate').hidden = false;
  if (!plans.length) {
    if (target.has('planId') || target.has('taskId') || target.getAll('projectId').length > 1) {
      stop('リンク先の案件・計画・タスクを確認してください。');
      return;
    }
    // 計画作成前でも、照合済みの案件で履歴を確認できるようにする。
    $('plan').replaceChildren();
    planId = null;
    tasks = [];
    displayed = { projectId, planId };
    $('workspace').classList.add('without-plan');
    $('workspace').hidden = $('content').hidden = false;
    bindBranches(false);
    verified = true;
    $('design').hidden = false;
    notify('実装計画がありません。先に設計資料から計画を作成してください。');
    return;
  }
  $('workspace').classList.remove('without-plan');
  const requested = target.get('planId');
  if (target.has('planId') && !plans.some((p) => p.id === requested)) {
    stop('リンク先のプロジェクトまたは計画と一致しません。作業対象を確認してください。');
    $('projects').hidden = false;
    return;
  }
  automatic = new Map(plans.filter((p) => p.material).map((p) => [p.id, p.material]));
  $('plan').replaceChildren(...plans.map((p) => option(p.id, p.title + ' ・ ' + p.id)));
  if (displayed?.projectId === projectId && plans.some((p) => p.id === displayed.planId))
    $('plan').value = displayed.planId;
  else if (requested) $('plan').value = requested;
  if (pending?.projectId === projectId) {
    $('plan').value = planId = pending.planId;
    verified = true;
    return recover(version);
  }
  return loadTasks(version);
}

// POST の応答がなくても保存済みの可能性がある。再試行は同じ計画の読取だけに限定する。
async function recover(version) {
  $('target').textContent = pending.label;
  $('workspace').hidden = true;
  $('recovery').hidden = false;
  $('retry').disabled = true;
  $('confirm-result').hidden = true;
  $('latest').replaceChildren();
  notify('保存結果が不明です。再送せずに一覧を再取得しています。', true);
  try {
    await pending.finished;
    if (version !== revision) return;
    const data = await readTasks();
    if (!(await current(version))) return;
    const known = pending.known;
    for (const task of data.tasks) {
      const prefix = known.has(task.id) ? '' : '一覧に追加：';
      $('latest').append(
        el('li', prefix + [task.title, task.id, statuses[task.status]].join(' ・ ')),
      );
    }
    if (!data.tasks.length) $('latest').append(el('li', 'タスクはありません。'));
    $('confirm-result').hidden = false;
    pending.data = data;
    notify('保存結果が不明です。再取得した一覧のタスク名と ID を確認してください。', true);
  } catch {
    if (version !== revision) return;
    notify(
      '保存結果が不明です。一覧の取得に失敗しました。「一覧を再取得」で保存結果を確認してください。',
      true,
    );
  } finally {
    if (version === revision) $('retry').disabled = false;
  }
  return 'message';
}
async function confirmResult(version) {
  if ($('confirm-result').hidden || !pending?.data || !(await current(version))) return;
  render(pending.data, pending.taskId);
  pending = undefined;
  $('recovery').hidden = true;
  $('workspace').hidden = false;
  notify('一覧を反映しました。必要な場合だけ改めて操作してください。');
  return 'message';
}
$('confirm-result').onclick = () => run(confirmResult);
$('retry').onclick = () => run(recover);

function save(action, fields = {}, message = '保存しました。') {
  if (!branches.discard()) return;
  const taskId = selected?.id;
  const body = JSON.stringify({ projectId, planId, action, ...fields });
  run(async (version) => {
    if (!(await current(version)) || !matches() || version !== revision) return;
    const request = api('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    pending = {
      projectId,
      planId,
      taskId,
      known: new Set(tasks.map((task) => task.id)),
      label: [
        $('plan').selectedOptions[0].textContent,
        fields.title ?? selected?.title,
        fields.taskId,
      ]
        .filter(Boolean)
        .join(' ・ '),
      // 同じ対象へ復帰した場合も、この更新が終わってから一覧を取得する。
      finished: Promise.allSettled([request]),
    };
    let result;
    try {
      result = await request;
      if (!(await current(version))) return;
      const before = selected && tabOf(stateOf(selected));
      const creating = action === 'create';
      render(result, creating ? result.tasks.at(-1).id : taskId, creating);
      if (action === 'update' && selected?.id === taskId) {
        const after = tabOf(stateOf(selected));
        if (after !== before)
          message += '「' + selected.title + '」は「' + taskTabs[after] + '」タブに移りました。';
      }
      pending = undefined;
    } catch (error) {
      if (version !== revision) return;
      if (!result && error.status >= 400 && error.status < 500) {
        pending = undefined;
        // 先行タスクの変更を保存できなかったときは、閉じたまま原因を隠さない。
        if (fields.dependsOn) $('dependency-box').open = true;
        if (await current(version)) throw error;
        return;
      }
      return recover(version);
    }
    notify(message);
    return action === 'resume' || action === 'pause' ? 'checkpoint' : 'message';
  });
}
$('checkpoint').tabIndex = -1;
$('refresh').onclick = () => {
  if (pending?.projectId === projectId && matches()) {
    sync();
    return;
  }
  if (discard() && branches.discard()) location.reload();
};
$('generate').onclick = () => {
  if (discard()) save('generate', {}, '工程を反映しました。');
};
$('add').onclick = () => choose();
$('plan').onchange = () => {
  if (!discard() || !branches.discard()) {
    $('plan').value = planId;
    return;
  }
  $('app-nav').selectionReady = run(async version => {
    await loadTasks(version);
    if (version === revision && verified)
      document.dispatchEvent(new document.defaultView.Event('ach:selection'));
  });
};
$('edit').oninput = () => {
  dirty = edited = true;
};
$('dependencies').addEventListener('change', countDependencies);
$('status').onchange = () => {
  $('status').dataset.taskStatus = $('status').value;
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
  const dependsOn = chosenDependencies();
  const description = $('description').value;
  if (!selected)
    return save('create', { title, dependsOn, ...(description ? { description } : {}) });
  const fields = { taskId: selected.id };
  if (description !== (selected.description ?? '')) fields.description = description;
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
$('check-phase').onclick = () => run(async (version) => {
  const query = new URLSearchParams({ projectId, phaseGate: '1' });
  const data = await api('/api/tasks?' + query, { cache: 'no-store' });
  if (!(await current(version)) || data.projectId !== projectId) return;
  notify('');
  const results = $('phase-results');
  if (!data.phases) {
    results.append('工程確認はオフです。', Object.assign(el('a', 'Tool設定'), {
      href: '/settings?view=tools' + location.hash,
    }));
    return;
  }
  for (const { phase, counts, evidence, href, action } of data.phases) {
    const group = el('details', undefined, 'fold');
    const summary = el('summary', phase + '　' + counts.join('、'));
    const list = el('ul');
    for (const { state, reason, ids, href: to, action: label } of evidence) {
      const item = el('li', [state, reason, ...ids].join('　'));
      if (to) item.append('　', Object.assign(el('a', label), { href: to + location.hash }));
      list.append(item);
    }
    group.append(summary, list, Object.assign(el('a', action), { href: href + location.hash }));
    results.append(group);
  }
});
async function recheck(version) {
  await current(version);
}
function resumePage() {
  if (document.visibilityState !== 'hidden' && verified) run(recheck);
}
document.addEventListener('ach:project-state', sync);
document.addEventListener('visibilitychange', resumePage);
document.defaultView.addEventListener('focus', resumePage);
document.defaultView.addEventListener('pageshow', (event) => {
  if (event.persisted) resumePage();
});
sync();
