const { document, location, fetch, confirm } = globalThis;
const $ = (id) => document.getElementById(id);
const base = '/api/ai-rules';
const log = '/instructions';
let data;
let draft;

async function api(path = '', body) {
  const response = await fetch(base + path, {
    headers: {
      Authorization: 'Bearer ' + location.hash.slice(1),
      'Content-Type': 'application/json',
    },
    ...(body && { method: 'POST', body: JSON.stringify({ ...body, projectId: data.projectId }) }),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error);
    error.status = response.status;
    throw error;
  }
  return result;
}

function listen(id, type, fn, output = 'status') {
  $(id).addEventListener(type, async (event) => {
    if (type === 'submit') event.preventDefault();
    $(output).textContent = '';
    try {
      await fn();
    } catch (error) {
      $(output).textContent = error.message;
    }
  });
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
}

function invalidate() {
  draft = null;
  $('record').disabled = true;
  $('preview').value = '';
}

async function history() {
  invalidate();
  const taskId = $('task').value;
  const list = $('history');
  list.textContent = taskId ? '履歴なし' : '先にタスクを登録してください。';
  if (!taskId) return;
  const result = await api(log + '?taskId=' + encodeURIComponent(taskId));
  if (taskId !== $('task').value) return;
  if (result.projectId !== data.projectId)
    throw new Error('作業対象が変わりました。再読込してください。');
  if (result.instructions.length)
    list.replaceChildren(
      ...result.instructions.reverse().map((item) => {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = item.createdAt + ' · ' + item.ai + ' · ' + item.id;
        const text = document.createElement('textarea');
        text.readOnly = true;
        text.rows = 8;
        text.value = item.instruction;
        details.append(summary, text);
        return details;
      }),
    );
}

async function load() {
  const next = await api();
  if (data && data.projectId !== next.projectId)
    throw new Error('作業対象が変わりました。再読込してください。');
  data = next;
  $('project').textContent = data.name;
  edit();
  options('task', data.tasks);
  options('template', data.templates);
  $('rules').replaceChildren('適用する規約 ');
  for (const rule of data.rules) {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = rule.id;
    label.append(box, rule.title);
    $('rules').append(label);
  }
  await history();
}

async function save(action) {
  const editor = $('editor');
  if (editor.inert || !data) return;
  editor.inert = true;
  let saved = false;
  try {
    await api('', {
      action,
      id: $('item').value,
      kind: $('kind').value,
      title: $('title').value,
      text: $('text').value,
    });
    saved = true;
    $('item').value = '';
    await load();
  } catch (error) {
    if (saved || !error.status)
      throw new Error(
        error.message + (saved ? ' 保存済みです。' : '') + ' 再読込して保存結果を確認してください。',
        { cause: error },
      );
    editor.inert = false;
    throw error;
  }
  editor.inert = false;
  $('status').textContent = '変更を保存しました。';
}

listen('kind', 'change', edit);
listen('item', 'change', edit);
listen('editor', 'submit', () => save($('item').value ? 'update' : 'create'));
listen('remove', 'click', () => confirm('選択した項目を削除しますか？') && save('delete'));
listen('task', 'change', history, 'notice');
listen('compose', 'input', invalidate, 'notice');
const paths = (id) => $(id).value.split('\n').filter(Boolean);
listen(
  'compose',
  'submit',
  async () => {
    invalidate();
    const input = {
      taskId: $('task').value,
      ai: $('ai').value,
      templateId: $('template').value,
      ruleIds: Array.from($('rules').querySelectorAll(':checked'), (box) => box.value),
      request: $('request').value,
      policy: {
        allowedPaths: paths('allowed'),
        deniedPaths: paths('denied'),
        maxFiles: $('files').valueAsNumber,
        maxLines: $('lines').valueAsNumber,
      },
    };
    draft = input;
    const result = await api(log, { ...input, action: 'preview' });
    if (draft !== input) return;
    input.previewId = result.previewId;
    $('preview').value = result.instruction;
    $('record').disabled = false;
  },
  'notice',
);
listen(
  'record',
  'click',
  async () => {
    $('record').disabled = true;
    await api(log, { ...draft, action: 'record' });
    await history();
    $('notice').textContent = '指示を記録しました。';
  },
  'notice',
);
load().catch((error) => {
  $('status').textContent = error.message;
});
