const { document, location, confirm, navigator, CSSStyleSheet } = globalThis;
const $ = (id) => document.getElementById(id);
const base = '/api/ai-rules';
const log = '/instructions';
let api;
let data;
let draft;
let historyVersion = 0;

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
  draft = null;
  $('record').disabled = $('copy').disabled = true;
  $('preview').value = $('feedback').textContent = $('notice').textContent = '';
}

function stop(message) {
  invalidate();
  historyVersion++;
  data = null;
  $('workspace').hidden = true;
  $('project').textContent = $('history').textContent = '';
  $('state').textContent = message;
  $('reload').hidden = false;
  $('projects').hidden = false;
}

async function post(path, body) {
  return api(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, projectId: data.projectId }),
  });
}

function report(error, output) {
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
}

async function history() {
  const version = ++historyVersion;
  const taskId = $('task').value;
  const list = $('history');
  list.textContent = taskId ? '履歴を読込中…' : '先にタスクを登録してください。';
  if (!taskId) return;
  try {
    const result = await api(base + log + '?taskId=' + encodeURIComponent(taskId));
    if (version !== historyVersion) return;
    if (result.projectId !== data.projectId)
      return stop('作業対象が変わりました。再読込してください。');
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
          return details;
        }),
      );
  } catch (error) {
    if (version === historyVersion) report(error, 'history');
  }
}

const selectedRules = () => Array.from($('rules').querySelectorAll(':checked'), (box) => box.value);

async function load(projectId) {
  const next = await api(base);
  if (projectId !== next.projectId) return stop('作業対象が変わりました。再読込してください。');
  if (data && $('task').value && !next.tasks.some((task) => task.id === $('task').value))
    return stop('タスクが削除されました。再読込してください。');
  data = next;
  $('project').textContent = data.name;
  edit();
  options('task', data.tasks);
  options('template', data.templates);
  const selected = selectedRules();
  $('rules').replaceChildren();
  for (const rule of data.rules) {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = rule.id;
    box.checked = selected.includes(rule.id);
    label.append(box, rule.title);
    $('rules').append(label);
  }
  const missing = [];
  if (!data.tasks.length) missing.push('タスク');
  if (!data.templates.length) missing.push('雛形');
  if (!data.rules.length) missing.push('規約');
  $('missing').textContent = missing.length ? missing.join('・') + 'を先に登録してください。' : '';
  $('compose').hidden = missing.length > 0;
  $('workspace').hidden = false;
  $('state').textContent = '';
  await history();
}

function lock(busy) {
  $('editor').inert = $('compose').inert = $('task').disabled = busy;
}

async function save(action) {
  if ($('editor').inert || !data) return;
  invalidate();
  lock(true);
  $('status').textContent = '保存中…';
  let saved = false;
  try {
    const target = { action, id: $('item').value, kind: $('kind').value };
    if (action !== 'delete')
      Object.assign(target, { title: $('title').value, text: $('text').value });
    await post('', target);
    saved = true;
    $('item').value = '';
    await load(data.projectId);
    $('status').textContent = action === 'delete' ? '削除しました。' : '変更を保存しました。';
  } catch (error) {
    if (saved || !error.status) {
      $('status').textContent =
        (saved ? '保存済みです。' : '') + '再読込して保存結果を確認してください。';
      $('reload').hidden = false;
      return;
    }
    report(error, 'status');
  }
  lock(false);
}

const paths = (id) => $(id).value.split('\n').filter(Boolean);
async function preview(event) {
  event.preventDefault();
  if (!data || $('compose').inert || $('compose').hidden) return;
  invalidate();
  const input = {
    taskId: $('task').value,
    ai: $('ai').value,
    templateId: $('template').value,
    ruleIds: selectedRules(),
    request: $('request').value,
    policy: {
      allowedPaths: paths('allowed'),
      deniedPaths: paths('denied'),
      maxFiles: $('files').valueAsNumber,
      maxLines: $('lines').valueAsNumber,
    },
  };
  if (!input.ruleIds.length) {
    $('feedback').textContent = '適用する規約を選択してください。';
    $('rules').querySelector('input').focus();
    return;
  }
  draft = input;
  $('feedback').textContent = '指示を作成中…';
  try {
    const result = await post(log, { ...input, action: 'preview' });
    if (draft !== input) return;
    input.previewId = result.previewId;
    $('preview').value = result.instruction;
    $('record').disabled = $('copy').disabled = false;
    $('feedback').textContent = input.ai + ' に渡す指示を作成しました。';
    $('preview').focus();
  } catch (error) {
    if (draft !== input) return;
    invalidate();
    report(error, 'feedback');
  }
}

async function record() {
  if (!draft?.previewId || $('record').disabled) return;
  lock(true);
  $('record').disabled = $('copy').disabled = true;
  $('notice').textContent = '記録中…';
  try {
    await post(log, { ...draft, action: 'record' });
    invalidate();
    $('notice').textContent = '指示を記録しました。';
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
  const current = draft;
  try {
    await navigator.clipboard.writeText($('preview').value);
    if (draft === current) $('notice').textContent = '全文をコピーしました。';
  } catch {
    if (draft !== current) return;
    $('preview').select();
    $('notice').textContent = '全文を選択しました。手動でコピーしてください。';
  }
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
  history();
};
$('compose').oninput = invalidate;
$('compose').onsubmit = preview;
$('record').onclick = record;
$('reload').onclick = () => location.reload();
$('projects').href = '/projects' + location.hash;

async function start() {
  ({ api } = await import($('client').href));
  const { activeProjectId } = await api('/api/projects');
  if (!activeProjectId) return stop('プロジェクトを選択してください。');
  await load(activeProjectId);
}
start().catch((error) => {
  stop('読込に失敗しました。再読込してください。');
  report(error, 'state');
});
