import { api } from '/static/api/client.js';
import { buttonRow, el } from '/static/utils/dom.js';
import { branchPanel } from './branches.js';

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
  for (const [label, items] of [
    ['確認済みの項目', notes.checked],
    ['残作業', notes.remaining],
  ]) {
    const list = el('ul');
    for (const text of items) list.append(el('li', text));
    $('notes').append(el('strong', label), items.length ? list : el('p', 'なし'));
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
      continue;
    }
    const missing = row.source === 'missing';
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
      return;
    }
    if (!Array.isArray(data.taskChecklists)) {
      list.textContent = '観点表の判定結果がありません。サーバーの対応状況を確認してください。';
      return;
    }
    showChecklists(taskId, data.taskChecklists);
  } catch {
    if (version === guidanceVersion && matches())
      list.textContent = '観点表を取得できませんでした。入力を保存してから再読込してください。';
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
  guidance(task);
}
function choose(task) {
  if (busy || !verified || !matches() || !$('recovery').hidden || !discard()) return;
  notify('');
  edit(task);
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
function render(data, id) {
  const reopen =
    branches.open && displayed?.projectId === projectId && displayed?.planId === planId;
  branches.reset();
  displayed = { projectId, planId };
  tasks = data.tasks;
  bindBranches(reopen);
  $('summary').textContent =
    '完了 ' + data.counts.done + ' / ' + data.total + ' 件（' + data.percent + '%）';
  document.querySelector('#content progress').value = data.percent;
  $('counts').textContent =
    Object.entries(statuses)
      .map(([key, label]) => {
        const paused = key === 'in_progress' ? data.resume.length : 0;
        return label + ' ' + (data.counts[key] - paused);
      })
      .join('　') +
    '　中断中 ' +
    data.resume.length;
  const names = new Map(tasks.map((t) => [t.id, t.title]));
  $('list').replaceChildren();
  for (const [index, task] of tasks.entries()) {
    const button = el('button', task.title);
    button.value = task.id;
    const row = buttonRow(
      button,
      'task-detail-' + index,
      el('small', task.id),
      el(
        'span',
        task.checkpoint ? '中断中' : statuses[task.status],
        'task-badge ' + (task.checkpoint ? 'paused' : task.status),
      ),
    );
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
  if (!tasks.length)
    $('list').textContent = 'タスクはありません。工程から生成するか、新規作成してください。';
  edit(tasks.find((t) => t.id === id) ?? tasks.find((t) => t.checkpoint) ?? tasks[0], data.resumed);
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
    render(result, requestedTask ?? (displayed?.planId === planId ? selected?.id : undefined));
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
      render(result, action === 'create' ? result.tasks.at(-1).id : taskId);
      pending = undefined;
    } catch (error) {
      if (version !== revision) return;
      if (!result && error.status >= 400 && error.status < 500) {
        pending = undefined;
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
    const group = el('details');
    const summary = el('summary', phase + '　' + counts.join('、'));
    const list = el('ul');
    for (const { state, reason, ids } of evidence)
      list.append(el('li', [state, reason, ...ids].join('　')));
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
