import { api } from '/static/api/client.js';

import { initialProjects, showProjects } from '/static/components/project-selector.js';

const $ = (id) => document.getElementById(id);
const editor = $('editor');
let active;
let selected;
let busy = false;
$('back').href = '/' + location.hash;

async function run(fn, loading = false) {
  if (busy) return;
  busy = true;
  if (!loading) $('message').textContent = '';
  document.querySelector('.columns').inert = true;
  try {
    await fn();
    if (loading) $('message').textContent = '';
  } catch (e) {
    $('message').textContent = e.message;
    $('retry').hidden = !loading;
  } finally {
    busy = false;
    document.querySelector('.columns').inert = !$('retry').hidden;
  }
}

function button(text, click) {
  const item = document.createElement('button');
  item.textContent = text;
  item.onclick = click;
  return item;
}

function renderTrace({ records, links = [] }) {
  $('records').replaceChildren(
    ...records.map((r) =>
      button([r.title, r.status, r.id].filter(Boolean).join(' ・ '), () =>
        run(async () => {
          const query = new URLSearchParams({ projectId: active.id, id: r.id });
          renderTrace(await api('/api/related?' + query));
        }),
      ),
    ),
  );
  if (!records.length) $('records').textContent = '登録された資料や作業はありません。';
  const items = links.map((l) => [l.fromId, l.relation, l.toId]);
  for (const r of records)
    for (const id of r.specIds ?? []) if (id !== r.id) items.push([id, '仕様の対象', r.id]);
  $('links').replaceChildren(
    ...items.map((parts) => {
      const li = document.createElement('li');
      li.textContent = parts.join(' → ');
      return li;
    }),
  );
}

function edit(project) {
  active = project;
  $('heading').textContent = project ? '作業中のプロジェクト' : '新規登録';
  $('identity').textContent = project?.id ?? '';
  for (const key of ['name', 'directory', 'language', 'framework'])
    editor.elements.namedItem(key).value = project?.[key] ?? '';
  editor.elements.namedItem('defaults').value = JSON.stringify(project?.defaults ?? {}, null, 2);
  $('save').textContent = project ? '変更を保存' : '登録して切替';
  $('remove').hidden = $('trace').hidden = !project;
  $('cancel').hidden = !!project || !selected;
  renderTrace(project ?? { records: [] });
}

function render({ projects, activeProjectId }, saved = false) {
  selected = projects.find((p) => p.id === activeProjectId);
  if (saved && $('app-nav').dataset.projectState === 'ready')
    showProjects({ projects, activeProjectId });
  $('hint').textContent = !projects.length
    ? 'まだ登録がありません。'
    : selected
      ? '名前を選ぶと作業対象が切り替わります。'
      : '作業対象を選択してください。';
  $('list').replaceChildren(
    ...projects.map((p) => {
      const item = button(p.name, () => submit({ action: 'switch', id: p.id }));
      const folder = document.createElement('small');
      folder.textContent = p.directory;
      item.append(folder);
      item.setAttribute('aria-label', p.name);
      item.setAttribute('aria-current', String(p.id === activeProjectId));
      return item;
    }),
  );
  edit(selected);
}

function submit(data) {
  return run(async () => {
    const body = JSON.stringify(data);
    if (new TextEncoder().encode(body).length > 4096)
      throw new Error(
        '変更内容が4096バイトを超えています。入力を短くするか、項目を分けて保存してください。',
      );
    render(
      await api('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      }),
      true,
    );
    $('message').textContent = {
      create: '登録しました。',
      update: '保存しました。',
      switch: '切り替えました。',
      remove: '登録を解除しました。',
    }[data.action];
  });
}

editor.onsubmit = (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(editor));
  try {
    data.defaults = JSON.parse(data.defaults);
  } catch {
    $('message').textContent = '初期設定のJSONを確認してください。';
    return;
  }
  if (active) {
    for (const key of Object.keys(data)) {
      if (JSON.stringify(data[key]) === JSON.stringify(active[key])) delete data[key];
    }
  }
  submit({ ...data, action: active ? 'update' : 'create', id: active?.id });
};
$('remove').onclick = () => {
  if (
    confirm(
      active.name + ' の登録と保存した関連データを解除しますか？ ローカルのソースは残ります。',
    )
  )
    submit({ action: 'remove', id: active.id });
};
$('all').onclick = () => renderTrace(active);
$('add').onclick = () => {
  edit();
  $('message').textContent = '';
  editor.elements.namedItem('name').focus();
};
$('cancel').onclick = () => {
  edit(selected);
  $('message').textContent = '';
  $('add').focus();
};
$('retry').onclick = () => location.reload();
run(async () => render(await initialProjects()), true);
