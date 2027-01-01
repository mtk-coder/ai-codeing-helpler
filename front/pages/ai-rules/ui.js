import { createView, statuses } from '/static/pages/ai-rules/view.js';

const { document, location, confirm, navigator } = globalThis;
const $ = (id) => document.getElementById(id);
const view = createView(document);
const { options, selectedRules } = view;
const base = '/api/ai-rules';
const log = '/instructions';
let api;
let data;
let draft;
let historyVersion = 0;
let historyPending = false;
let recordedTask;
const nav = $('app-nav').dataset;
let revision = 0;
let stopped = false;
let suspended = true;
// URL で指定されたタスクを使えない状態。先頭の別タスクを選ばず、選び直しを待つ。
let invalidTask = false;
let instruction = '';
// コピー済みの入力と照合用IDだけを保持し、復帰時に本文を再生成する。
let copied;
let outgoing;
const manual = new Map();
let attachments;
let unmount;
let editorVersion = 0;
let checkDraft;
const checkModule = '/static/shared/draft-check.js';
import(checkModule)
  .then(({ mountCheck }) => {
    checkDraft = mountCheck(
      $('size'),
      () => data?.projectId,
      () => $('kind').value === 'RULE',
      () => ({ kind: 'RULE', title: $('title').value, content: $('text').value }),
    );
  })
  .catch(() => {});

function detach() {
  editorVersion++;
  unmount?.();
  unmount = null;
  $('attachments').replaceChildren();
}

function editorInput(action = $('item').value ? 'update' : 'create') {
  const target = { action, kind: $('kind').value };
  if (action !== 'create') target.id = $('item').value;
  if (action !== 'delete')
    Object.assign(target, { title: $('title').value, text: $('text').value });
  return target;
}

function showDraft() {
  view.renderDraft(editorInput(), data.projectId, attachments);
}

function materials() {
  detach();
  showDraft();
  $('materials').hidden = $('kind').value !== 'RULE';
  if ($('materials').hidden) return;
  const ownerId = $('item').value;
  const container = $('attachments');
  if (attachments && !ownerId) {
    container.textContent = '先に規約を保存し、編集対象から選択してください。';
    return;
  }
  const projectId = data.projectId;
  const version = editorVersion;
  try {
    if (attachments) {
      unmount = attachments.mountAttachments(container, {
        projectId,
        kind: 'rule',
        ownerId,
        onImport({ text }) {
          if (
            version !== editorVersion ||
            data?.projectId !== projectId ||
            $('item').value !== ownerId ||
            $('editor').inert ||
            suspended ||
            stopped
          )
            return;
          checkDraft?.reset();
          $('text').value += ($('text').value ? '\n\n' : '') + text;
          showDraft();
          invalidate();
          $('status').textContent = '下書きに追加しました。本文を確認して更新してください。';
        },
      });
      return;
    }
  } catch {
    detach();
  }
  container.textContent = '共通添付を利用できません。本文は直接編集できます。';
}

function clearDelivery() {
  outgoing = null;
  $('deliver').disabled = $('outgoing').hidden = $('doubts').hidden = true;
  $('doubts').replaceChildren();
  $('destination').textContent = $('payload').value = $('delivery').textContent = '';
}

// 値は受け取らず、場所と語だけを示す。
function describeCautions({ cautions: rows, moreCautions: more }) {
  const list = document.createElement('ul');
  for (const { place, line, name } of rows) {
    const item = document.createElement('li');
    item.textContent = place + '　' + line + '行目　「' + name + '」の近く ●●●●';
    list.append(item);
  }
  if (more) {
    const item = document.createElement('li');
    item.textContent = 'ほかに' + more + '件あります。';
    list.append(item);
  }
  list.prepend('機密かどうかを判断できない記述があります。機密であれば伏せ字にしてください。');
  return list;
}

function chooseTargets(codexReady) {
  clearDelivery();
  view.renderTargets(draft, data?.targets, codexReady);
}

function invalidate() {
  recordedTask = null;
  draft = null;
  chooseTargets();
  copied = null;
  instruction = '';
  $('record').disabled = $('copy').disabled = true;
  $('preview').value = $('feedback').textContent = $('notice').textContent = '';
}

function stop(message) {
  stopped = true;
  detach();
  manual.clear();
  revision++;
  invalidate();
  historyVersion++;
  data = null;
  $('workspace').hidden = true;
  $('project').textContent = $('history').textContent = '';
  $('state').textContent = message;
  $('reload').hidden = false;
  $('projects').hidden = false;
}

function mismatch() {
  stop('作業対象が変わりました。再読込してください。');
  document.dispatchEvent(new globalThis.Event('ach:project-resync'));
}

// タブ復帰やナビの変更より前に開始した照合結果は採用しない。
async function verify(version) {
  if (stopped || version !== revision || nav.projectState !== 'ready') return false;
  let activeProjectId;
  try {
    ({ activeProjectId } = await api('/api/projects', { cache: 'no-store' }));
  } catch {
    if (version === revision) stop('作業対象を確認できません。再読込してください。');
    return false;
  }
  if (version !== revision || nav.projectState !== 'ready') return false;
  if (
    (activeProjectId || '') !== nav.activeProjectId ||
    (data && data.projectId !== activeProjectId)
  ) {
    mismatch();
    return false;
  }
  if (!activeProjectId) {
    stop('プロジェクトを選択してください。');
    return false;
  }
  return true;
}

function send(path, body) {
  return api(base + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(body.action === 'create' && body.kind === 'RULE'
        ? { 'X-Registration-Id': globalThis.crypto.randomUUID() }
        : {}),
    },
    body: JSON.stringify({ ...body, projectId: data.projectId }),
  });
}

async function post(path, body) {
  const current = draft;
  const version = revision;
  if (suspended || !(await verify(version)) || version !== revision || current !== draft) return;
  const result = await send(path, body);
  if ((await verify(version)) && version === revision) return result;
}

function report(error, output) {
  if (error.status === 413) {
    $(output).textContent =
      '依頼用 JSON の上限は 1 MiB です。依頼・パス・選択件数を減らしてください。旧サーバーでは 4,096 バイトまでです。';
    return;
  }
  if (error.status === 403 || error.message.includes('作業対象') || error.message.includes('URL')) {
    stop(error.message);
    return;
  }
  $(output).textContent = error.status ? error.message : '通信に失敗しました。再度お試しください。';
}

function edit() {
  const items = $('kind').value === 'RULE' ? data.rules : data.templates;
  options('item', [{ id: '', title: '新規作成' }, ...items]);
  const item = items.find((x) => x.id === $('item').value);
  $('title').value = item?.title ?? '';
  $('text').value = item?.text ?? '';
  $('remove').disabled = !item;
  $('save').textContent = item ? '更新' : '新規保存';
  $('status').textContent = '';
  materials();
  checkDraft?.reset();
  checkDraft?.refresh();
}

async function history() {
  const version = ++historyVersion;
  const generation = revision;
  const taskId = $('task').value;
  historyPending = Boolean(taskId);
  if (taskId) $('review').href = '/review?' + new globalThis.URLSearchParams({view:'proposal',projectId:data.projectId,taskId}) + location.hash;
  const list = $('history');
  list.textContent = taskId ? '履歴を読込中…' : '先にタスクを登録してください。';
  view.heading('history', '', taskId ? '読込中' : '');
  if (!taskId) return;
  try {
    const result = await api(base + log + '?taskId=' + encodeURIComponent(taskId));
    if (version !== historyVersion) return;
    if (!(await verify(generation)) || generation !== revision || version !== historyVersion)
      return;
    if (result.projectId !== data.projectId) return mismatch();
    view.renderHistory(list, result);
  } catch (error) {
    if (version !== historyVersion) return;
    view.heading('history', '', '取得できません');
    report(error, 'history');
  } finally {
    if (version === historyVersion) historyPending = false;
  }
}

const activeTask = () => data.tasks.find((task) => task.id === $('task').value);

function renderRules() {
  view.renderRules(activeTask(), data.rules, manual);
}

async function saveRules(inherit) {
  if (suspended || $('compose').inert || !data) return;
  const task = activeTask();
  if (!task?.canSetRules) return;
  invalidate();
  lock(true);
  try {
    const result = await post('', {
      action: 'setTaskRules',
      taskId: task.id,
      ...(inherit ? {} : { ruleIds: selectedRules() }),
    });
    if (!result || !data || task !== activeTask()) return;
    Object.assign(task, result);
    manual.delete(task.id);
    renderRules();
    $('feedback').textContent = 'タスクの初期値を更新しました。指示を再確認してください。';
  } catch (error) {
    if (error.status === 413)
      $('feedback').textContent =
        '初期値の保存は 4,096 バイトまでです。選択件数を減らしてください。';
    else report(error, 'feedback');
    if (!error.status) stop('初期値の保存結果を再読込して確認してください。');
  } finally {
    lock(false);
  }
}

// 指定がなければ従来どおり先頭を選ぶ。指定は案件・計画の所属まで一致した場合だけ使う。
function chooseRequested() {
  const query = new globalThis.URLSearchParams(location.search);
  invalidTask = false;
  if (!query.has('taskId')) return;
  const task = data.tasks.find((row) => row.id === query.get('taskId'));
  const expected = { taskId: task?.id, projectId: data.projectId, planId: task?.planId };
  invalidTask = Object.entries(expected).some(
    ([key, value]) =>
      query.getAll(key).length > 1 || (query.has(key) && (!value || query.get(key) !== value)),
  );
  if (invalidTask) $('task').selectedIndex = -1;
  else $('task').value = task.id;
}

function showCompose() {
  const missing = [];
  if (!data.tasks.length) missing.push('タスク');
  if (!data.templates.length) missing.push('雛形');
  if (!data.rules.length) missing.push('規約');
  $('missing').textContent = invalidTask
    ? '指定されたタスクが見つかりません。タスクを選び直してください。'
    : missing.length
      ? missing.join('・') + 'を先に登録してください。'
      : '';
  $('compose').hidden = invalidTask || !data.tasks.length || !data.rules.length;
}

async function load(projectId, version = revision, refresh = false) {
  const current = draft;
  const next = await api(base, { cache: 'no-store' });
  if (!(await verify(version)) || version !== revision || (refresh && current !== draft)) return;
  if (projectId !== next.projectId) return mismatch();
  if (data && $('task').value && !next.tasks.some((task) => task.id === $('task').value))
    return stop('タスクが削除されました。再読込してください。');
  const initial = !data;
  data = next;
  $('project').textContent = data.name;
  // 復帰時にも初期値を読み直す。規約編集中の本文や手動選択は上書きしない。
  if (!refresh) edit();
  options('task', data.tasks);
  if (initial || invalidTask) chooseRequested();
  options('template', data.templates);
  renderRules();
  showCompose();
  $('generate').disabled = !data.templates.length;
  $('workspace').hidden = false;
  $('state').textContent = '';
  if (!refresh || historyPending) history();
  if (invalidTask) $('history').textContent = 'タスクを選び直してください。';
}

function lock(busy) {
  $('materials').inert =
    $('external').inert =
    $('editor').inert =
    $('compose').inert =
    $('task').disabled =
      busy;
}

async function save(action) {
  if (suspended || $('editor').inert || !data) return;
  invalidate();
  lock(true);
  $('status').textContent = '保存中…';
  let saved = false;
  try {
    const target = editorInput(action);
    const version = revision;
    const result = await post('', target);
    if (!result) return;
    saved = true;
    $('editor').dispatchEvent(new document.defaultView.Event('ach:saved', { bubbles: true }));
    $('item').value = '';
    await load(data.projectId);
    if (stopped || version !== revision) return;
    $('status').textContent = action === 'delete' ? '削除しました。' : '変更を保存しました。';
    if (result.taskGeneration) {
      const { showGeneration } = await import($('dom').href);
      if (!stopped && version === revision)
        showGeneration($('status'), result.taskGeneration, data.projectId);
    }
  } catch (error) {
    if (saved || !error.status) {
      $('status').textContent =
        (saved ? '保存済みです。' : '') + '再読込して保存結果を確認してください。';
      $('reload').hidden = false;
      return;
    }
    if (error.status === 413)
      $('status').textContent =
        '保存上限を超えました。本文を短くしてください。長文保存には対応サーバーが必要です。';
    else report(error, 'status');
  }
  lock(false);
}

const paths = (id) => $(id).value.split('\n').filter(Boolean);
async function preview(event) {
  event.preventDefault();
  if (suspended || !data || $('compose').inert || $('compose').hidden) return;
  invalidate();
  const input = {
    taskId: $('task').value,
    ai: $('ai').value,
    templateId: $('template').value,
    ...(manual.has($('task').value) ? { ruleIds: selectedRules() } : {}),
    request: $('request').value,
    policy: {
      allowedPaths: paths('allowed'),
      deniedPaths: paths('denied'),
      maxFiles: $('files').valueAsNumber,
      maxLines: $('lines').valueAsNumber,
    },
  };
  if ($('storeRules').disabled) {
    $('feedback').textContent =
      '利用できない規約があります。再読込するか、規約を選び直してください。';
    return;
  }
  if (!selectedRules().length) {
    $('feedback').textContent = '適用する規約を選択してください。';
    $('rules-fold').open = true;
    $('rules').querySelector('input').focus();
    return;
  }
  draft = input;
  $('feedback').textContent = '指示を作成中…';
  try {
    const result = await post(log, { ...input, action: 'preview' });
    if (!result || draft !== input) return;
    if (
      result.ruleSource &&
      !input.ruleIds &&
      (result.ruleSource !== activeTask().ruleSource ||
        JSON.stringify(result.ruleIds) !== JSON.stringify(activeTask().ruleIds))
    ) {
      Object.assign(activeTask(), { ruleSource: result.ruleSource, ruleIds: result.ruleIds });
      renderRules();
      invalidate();
      $('feedback').textContent = '初期値が変わりました。選択を再確認してください。';
      return;
    }
    input.previewId = result.previewId;
    chooseTargets(result.codexReady);
    $('preview').value = instruction = result.instruction;
    $('record').disabled = $('copy').disabled = false;
    $('feedback').textContent = input.ai + ' に渡す指示を作成しました。';
    if (result.cautions?.length) $('feedback').append(describeCautions(result));
    $('preview').focus();
  } catch (error) {
    if (draft !== input) return;
    if (!input.ruleIds && error.status === 409) {
      try {
        await load(data.projectId, revision, true);
      } catch {
        if (draft === input) stop('初期値を確認できません。再読込してください。');
        return;
      }
    }
    if (draft !== input) return;
    invalidate();
    report(error, 'feedback');
  }
}

function showRecorded() {
  $('notice').textContent = '指示を記録しました。';
}

async function record() {
  if (suspended || !draft?.previewId || $('record').disabled) return;
  lock(true);
  $('record').disabled = $('copy').disabled = true;
  $('notice').textContent = '記録中…';
  try {
    if (!(await post(log, { ...draft, action: 'record' }))) return;
    invalidate();
    $('compose').dispatchEvent(new document.defaultView.Event('ach:saved', { bubbles: true }));
    recordedTask = $('task').value;
    showRecorded();
  } catch (error) {
    invalidate();
    if (!error.status) {
      $('notice').textContent = '記録の成否が不明です。再読込して履歴を確認してください。';
      $('reload').hidden = false;
      return;
    }
    report(error, 'notice');
  }
  lock(false);
  if (data) await history();
}

$('copy').onclick = async () => {
  if (suspended || $('copy').disabled || !draft?.previewId) return;
  const current = draft;
  const version = revision;
  $('copy').disabled = $('record').disabled = true;
  $('preview').value = '';
  $('notice').textContent = '作業対象を確認中…';
  try {
    const result = await post(log, { ...current, action: 'preview' });
    if (!result || version !== revision || current !== draft) return;
    if (result.previewId !== current.previewId || result.instruction !== instruction) {
      invalidate();
      $('notice').textContent = '指示の内容が変わりました。再確認してください。';
      return;
    }
  } catch (error) {
    if (version !== revision || current !== draft) return;
    invalidate();
    report(error, 'notice');
    return;
  }
  $('preview').value = instruction;
  $('record').disabled = false;
  try {
    await navigator.clipboard.writeText(instruction);
    if (version === revision && draft === current) {
      copied = current;
      $('notice').textContent = '全文をコピーしました。';
    }
  } catch {
    if (version !== revision || draft !== current) return;
    $('preview').select();
    $('notice').textContent = '全文を選択しました。手動でコピーしてください。';
  } finally {
    if (version === revision && draft === current) $('copy').disabled = false;
  }
};
$('review').href = '/review?view=proposal' + location.hash;
$('targets').onchange = () => {
  clearDelivery();
  view.countTargets();
};
$('prepare').onclick = async () => {
  if (!draft?.previewId || suspended || $('external').inert) return;
  clearDelivery();
  const targetPaths = Array.from($('targets').querySelectorAll(':checked'), (box) => box.value);
  if (!targetPaths.length) {
    $('targets-fold').open = true;
    $('delivery').textContent = '送信するファイルを選択してください。';
    return;
  }
  const input = { ...draft, targetPaths };
  outgoing = input;
  $('delivery').textContent = '版と内容を確認中…';
  try {
    const result = await post(log, { ...input, action: 'providerPreview' });
    if (!result || outgoing !== input) return;
    input.confirmation = result.confirmation;
    $('destination').textContent = [
      result.endpoint,
      result.payload.model,
      result.analysisId,
      ...result.targetPaths,
    ].join(' · ');
    $('payload').value = JSON.stringify(result.payload, null, 2);
    $('outgoing').hidden = $('deliver').disabled = false;
    if (result.cautions?.length) {
      const label = document.createElement('label');
      const box = Object.assign(document.createElement('input'), { type: 'checkbox' });
      box.onchange = () => {
        input.acknowledged = box.checked;
        $('deliver').disabled = !box.checked;
      };
      label.append(box, ' 示された箇所を確認し、機密ではないと判断しました');
      $('doubts').append(describeCautions(result), label);
      $('deliver').disabled = true;
      $('doubts').hidden = false;
    }
    $('delivery').textContent = '';
    $('payload').focus();
  } catch (error) {
    if (outgoing !== input) return;
    invalidate();
    report(error, 'delivery');
  }
};
$('deliver').onclick = async () => {
  if (!outgoing?.confirmation || suspended || $('deliver').disabled || $('editor').inert) return;
  const input = outgoing;
  lock(true);
  $('deliver').disabled = true;
  $('delivery').textContent = '送信中…';
  let message;
  try {
    const result = await post(log, { ...input, action: 'send', approved: true });
    if (!result) return;
    $('compose').dispatchEvent(new document.defaultView.Event('ach:saved', { bubbles: true }));
    message = statuses[result.status] + ' · ' + result.resultId + '。履歴を確認してください。';
  } catch (error) {
    message = error.status
      ? error.message
      : '結果不明です。再送せず、再読込して履歴を確認してください。';
  } finally {
    invalidate();
    lock(false);
  }
  if (!data) return;
  $('delivery').textContent = message;
  await history();
};
$('kind').onchange = $('item').onchange = edit;
$('editor').onsubmit = (event) => {
  event.preventDefault();
  save($('item').value ? 'update' : 'create');
};
$('remove').onclick = () =>
  confirm('「' + $('item').selectedOptions[0].textContent + '」を削除しますか？') && save('delete');
$('task').onchange = () => {
  invalidTask = false;
  invalidate();
  $('compose').reset();
  showCompose();
  renderRules();
  history();
  document.dispatchEvent(new document.defaultView.Event('ach:selection'));
};
$('rules').onchange = () => {
  invalidate();
  const selected = selectedRules();
  manual.set($('task').value, selected);
  view.describeRules(activeTask(), 'manual', selected);
};
$('resetRules').onclick = () => {
  invalidate();
  manual.delete($('task').value);
  renderRules();
};
$('storeRules').onclick = () => saveRules(false);
$('inheritRules').onclick = () => saveRules(true);
$('editor').oninput = () => {
  invalidate();
  showDraft();
};
$('render').ontoggle = () => {
  if (data) showDraft();
};
$('compose').oninput = invalidate;
$('compose').onsubmit = preview;
$('record').onclick = record;
$('reload').onclick = () => location.reload();
$('projects').href = '/projects' + location.hash;

function suspend() {
  if (stopped) return;
  if ($('editor').inert) {
    stop('再読込して保存・記録の結果を確認してください。');
    return;
  }
  revision++;
  // 復帰後にGETだけを再開できるよう、未完了の印を残して旧応答を無効化する。
  historyVersion++;
  suspended = true;
  $('workspace').inert = true;
  const previous = copied;
  const recorded = recordedTask;
  invalidate();
  if (nav.projectState === 'ready' || nav.projectState === 'loading') {
    copied = previous;
    recordedTask = recorded;
  }
}

async function recheckCopy(version) {
  const { previewId, ...input } = copied;
  try {
    const result = await send(log, { ...input, action: 'preview' });
    if (!(await verify(version)) || version !== revision || !copied) return;
    if (result.previewId === previewId) {
      draft = copied;
      chooseTargets(result.codexReady);
      $('preview').value = instruction = result.instruction;
      $('record').disabled = $('copy').disabled = false;
      $('notice').textContent = 'コピーした指示と同じ内容であることを再確認しました。';
      return;
    }
    invalidate();
    $('notice').textContent = '指示の内容が変わりました。再読込して確認してください。';
  } catch (error) {
    if (version !== revision) return;
    invalidate();
    report(error, 'notice');
  }
}

async function resume() {
  if (stopped) return;
  suspend();
  if (stopped) return;
  const version = revision;
  $('state').textContent = '作業対象を確認中…';
  if (nav.projectState !== 'ready') {
    if (nav.projectState === 'error' || !nav.projectState) {
      $('state').textContent = 'ナビで作業対象を確認できません。再読込してください。';
      $('reload').hidden = false;
    }
    return;
  }
  if (!(await verify(version)) || version !== revision) return;
  try {
    await load(nav.activeProjectId, version, Boolean(data));
  } catch (error) {
    if (version === revision) {
      stop('読込に失敗しました。再読込してください。');
      report(error, 'state');
    }
    return;
  }
  if (version !== revision) return;
  if (copied) await recheckCopy(version);
  if (version !== revision) return;
  if (recordedTask === $('task').value) showRecorded();
  suspended = $('workspace').inert = false;
  $('reload').hidden = true;
  $('state').textContent = '';
}

async function start() {
  ({ api } = await import($('client').href));
  import($('attachments').dataset.module)
    .then((module) => {
      attachments = module;
      if (data && !stopped) materials();
    })
    .catch(() => {
      /* 未導入時は原文編集を維持する */
    });
  // 共通ナビは、タスクの読込が終わるまで移動を待つ。
  let awaken;
  const reload = () => {
    const ready = resume();
    awaken?.(ready);
    awaken = null;
    return ($('app-nav').selectionReady = ready);
  };
  // 読込前に離れた場合は、復帰後の読込まで「確認中」のままにする。使えない指定とは扱わない。
  const pause = () => {
    suspend();
    if (data || stopped || awaken) return;
    $('app-nav').selectionReady = new Promise((resolve) => {
      awaken = resolve;
    });
  };
  document.addEventListener('ach:project-state', reload);
  globalThis.addEventListener('focus', reload);
  globalThis.addEventListener('blur', pause);
  document.addEventListener('visibilitychange', () => (document.hidden ? pause() : reload()));
  globalThis.addEventListener('pageshow', (event) => {
    if (event.persisted) reload();
  });
  await reload();
}
$('app-nav').selectionReady = start().catch((error) => {
  stop('読込に失敗しました。再読込してください。');
  report(error, 'state');
});
