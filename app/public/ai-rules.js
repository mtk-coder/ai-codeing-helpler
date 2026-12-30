const { document, location, confirm, navigator, CSSStyleSheet } = globalThis;
const $ = (id) => document.getElementById(id);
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
  const input = editorInput();
  const bytes = (value) => new globalThis.Blob([JSON.stringify(value)]).size;
  const size = bytes({ ...input, projectId: data.projectId });
  const limit = 1048576 + (input.id ? bytes({ id: input.id }) - 1 : 0);
  $('size').textContent =
    '保存用 JSON 全体 ' +
    size.toLocaleString('ja-JP') +
    ' バイト / 上限 ' +
    limit.toLocaleString('ja-JP') +
    ' バイト（1 MiB、更新時のみ ID 欄の増分を加算）。旧サーバーでは 4,096 バイトまでです。' +
    (size > limit ? '。本文を短くしてください。' : '');
  const target = $('markdown');
  target.replaceChildren();
  if (!$('render').open) return;
  if (attachments) {
    try {
      attachments.renderMarkdown(target, $('text').value);
      return;
    } catch {
      /* 原文に戻す */
    }
  }
  target.textContent = 'Markdown 表示を利用できないため原文を表示します。\n' + $('text').value;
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
  $('deliver').disabled = $('outgoing').hidden = true;
  $('destination').textContent = $('payload').value = $('delivery').textContent = '';
}

function chooseTargets(codexReady) {
  clearDelivery();
  $('external').disabled = draft?.ai !== 'Claude' && !(draft?.ai === 'Codex' && codexReady);
  if (draft?.ai === 'Codex' && !codexReady)
    $('delivery').textContent = '直接送信には AI接続設定 でログインし、指示を再確認してください。';
  if (draft) $('deliver').textContent = '確認した内容を ' + draft.ai + ' に送信';
  $('targets').replaceChildren();
  if ($('external').disabled) return;
  const { allowedPaths, deniedPaths } = draft.policy;
  const key = (s) => s.normalize('NFC').toLowerCase();
  const match = (path, p) => (p.endsWith('/') ? path.startsWith(p) : path === p);
  for (const path of new Set(data.targets?.[draft.taskId] ?? [])) {
    if (
      !allowedPaths.some((p) => match(path, p)) ||
      deniedPaths.some((p) => match(key(path), key(p)))
    )
      continue;
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = path;
    label.append(box, path);
    $('targets').append(label);
  }
  $('prepare').disabled = !$('targets').childElementCount;
  if ($('prepare').disabled)
    $('delivery').textContent =
      '対象がありません。実装支援で影響を分析し、再読込して許可範囲を確認してください。';
}

const statuses = {
  pending: '送信中または結果不明',
  success: '成功',
  invalid: '応答形式または内容を確認できません',
  unknown: '結果不明',
  failed: '送信失敗',
};

function showResult(details, row) {
  const info = document.createElement('p');
  info.textContent = [
    statuses[row.status],
    row.endpoint,
    row.model,
    row.resultId,
    row.analysisId,
    row.targetVersion,
    ...row.targetPaths,
    ...row.changeIds,
  ].join(' · ');
  details.append(info);
  if (row.status === 'success') {
    const result = document.createElement('textarea');
    result.readOnly = true;
    result.rows = 9;
    result.setAttribute('aria-label', '未検証の生成結果 ' + row.resultId);
    result.value = row.text;
    details.append(result);
  }
}

// 既存の配信パスと CSP を維持し、この画面だけにスタイルを適用する。
if (CSSStyleSheet?.prototype.replaceSync) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    #instructions {overflow-wrap:anywhere}
    #instructions .pair {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 16px}
    #instructions label {display:block;margin:10px 0;min-width:0}
    #instructions :is(input:not([type=checkbox]),textarea,select) {
      display:block;width:100%;margin:4px 0 10px;padding:9px 12px;
      font:inherit;color:var(--text);background:var(--surface);
      border:1px solid var(--border);border-radius:8px;resize:vertical
    }
    #instructions fieldset {min-width:0;border:1px solid var(--border);border-radius:8px}
    #instructions input[type=checkbox] {width:18px;height:18px;vertical-align:middle;margin-right:10px;accent-color:var(--accent)}
    #instructions summary {padding:10px 0;cursor:pointer;border-top:1px solid var(--border)}
    #instructions :focus-visible {outline:2px solid var(--accent);outline-offset:3px}
    #instructions :is(a,[role=status],#missing) {color:var(--accent)}
    #instructions #remove {color:#ffb8ad}
    #instructions :is(#markdown,pre) {white-space:pre-wrap;max-height:28rem;overflow:auto}
    #instructions .actions {flex-wrap:wrap}
    #instructions #attachments {overflow:auto}
    #instructions #attachments table {border-collapse:collapse}
    #instructions #attachments td {padding:4px;border:1px solid var(--border)}
    #instructions h3 {margin-top:20px}
    #instructions p {color:var(--muted)}
    @media(max-width:600px){
      #instructions {padding:20px 12px}
      #instructions section {padding:14px}
      #instructions .pair {grid-template-columns:minmax(0,1fr)}
    }
  `);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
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

function options(id, items) {
  const previous = $(id).value;
  $(id).replaceChildren(
    ...items.map((item) => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.title;
      return option;
    }),
  );
  if (items.some((item) => item.id === previous)) $(id).value = previous;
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
  if (!taskId) return;
  try {
    const result = await api(base + log + '?taskId=' + encodeURIComponent(taskId));
    if (version !== historyVersion) return;
    if (!(await verify(generation)) || generation !== revision || version !== historyVersion)
      return;
    if (result.projectId !== data.projectId) return mismatch();
    list.textContent = 'このタスクの記録はありません。';
    if (result.instructions.length)
      list.replaceChildren(
        ...result.instructions.reverse().map((item) => {
          const details = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent =
            new Date(item.createdAt).toLocaleString('ja-JP') + ' · ' + item.ai + ' · ' + item.id;
          const text = document.createElement('textarea');
          text.readOnly = true;
          text.rows = 8;
          text.setAttribute('aria-label', '記録した指示 ' + item.id);
          text.value = item.instruction;
          details.append(summary, text);
          const row = result.results?.find((r) => r.instructionId === item.id);
          if (row) {
            summary.textContent += ' · ' + statuses[row.status];
            showResult(details, row);
          }
          return details;
        }),
      );
    if (result.hiddenCount) {
      if (!result.instructions.length) list.replaceChildren();
      const warning = document.createElement('p');
      warning.textContent =
        '本文またはパスの安全性を確認できない指示と関連する結果を非表示にしました（指示 ' +
        result.hiddenCount +
        ' 件）。保存内容は変更していません。';
      list.append(warning);
    }
  } catch (error) {
    if (version === historyVersion) report(error, 'history');
  } finally {
    if (version === historyVersion) historyPending = false;
  }
}

const selectedRules = () => Array.from($('rules').querySelectorAll(':checked'), (box) => box.value);

const activeTask = () => data.tasks.find((task) => task.id === $('task').value);
const sources = {
  manual: '手動で変更',
  task: 'タスクの初期値',
  project: '案件の初期値',
  none: '初期値は未指定',
};

function renderRules() {
  const task = activeTask();
  const source = manual.has(task?.id) ? 'manual' : (task?.ruleSource ?? 'none');
  const selected = manual.get(task?.id) ?? task?.ruleIds ?? [];
  $('rules').replaceChildren();
  for (const rule of data.rules) {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = rule.id;
    box.checked = Array.isArray(selected) && selected.includes(rule.id);
    label.append(box, rule.title);
    $('rules').append(label);
  }
  describeRules(source, selected);
}

function describeRules(source, selected) {
  const task = activeTask();
  const missing = !Array.isArray(selected) || selected.length !== selectedRules().length;
  $('reason').textContent =
    sources[source] +
    '。' +
    (missing
      ? '利用できない規約があります。選び直してください。'
      : selected.length
        ? selected.length + ' 件を適用します。'
        : '適用なし。規約を選択してください。');
  $('resetRules').disabled = source !== 'manual';
  $('storeRules').hidden = $('inheritRules').hidden = $('ruleHelp').hidden = !task?.canSetRules;
  $('storeRules').disabled = missing;
  $('inheritRules').disabled = task?.ruleSource !== 'task';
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

async function load(projectId, version = revision, refresh = false) {
  const current = draft;
  const next = await api(base, { cache: 'no-store' });
  if (!(await verify(version)) || version !== revision || (refresh && current !== draft)) return;
  if (projectId !== next.projectId) return mismatch();
  if (data && $('task').value && !next.tasks.some((task) => task.id === $('task').value))
    return stop('タスクが削除されました。再読込してください。');
  data = next;
  $('project').textContent = data.name;
  // 復帰時にも初期値を読み直す。規約編集中の本文や手動選択は上書きしない。
  if (!refresh) edit();
  options('task', data.tasks);
  options('template', data.templates);
  renderRules();
  const missing = [];
  if (!data.tasks.length) missing.push('タスク');
  if (!data.templates.length) missing.push('雛形');
  if (!data.rules.length) missing.push('規約');
  $('missing').textContent = missing.length ? missing.join('・') + 'を先に登録してください。' : '';
  $('compose').hidden = !data.tasks.length || !data.rules.length;
  $('generate').disabled = !data.templates.length;
  $('workspace').hidden = false;
  $('state').textContent = '';
  if (!refresh || historyPending) history();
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
$('targets').onchange = clearDelivery;
$('prepare').onclick = async () => {
  if (!draft?.previewId || suspended || $('external').inert) return;
  clearDelivery();
  const targetPaths = Array.from($('targets').querySelectorAll(':checked'), (box) => box.value);
  if (!targetPaths.length) {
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
  invalidate();
  $('compose').reset();
  renderRules();
  history();
};
$('rules').onchange = () => {
  invalidate();
  const selected = selectedRules();
  manual.set($('task').value, selected);
  describeRules('manual', selected);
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
  document.addEventListener('ach:project-state', resume);
  globalThis.addEventListener('focus', resume);
  globalThis.addEventListener('blur', suspend);
  document.addEventListener('visibilitychange', () => (document.hidden ? suspend() : resume()));
  globalThis.addEventListener('pageshow', (event) => {
    if (event.persisted) resume();
  });
  await resume();
}
start().catch((error) => {
  stop('読込に失敗しました。再読込してください。');
  report(error, 'state');
});
