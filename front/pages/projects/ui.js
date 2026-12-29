import { api } from '/static/api/client.js';

import {
  changes,
  fetchProjects,
  snapshot,
  showProjects,
} from '/static/components/project-selector.js';

const $ = (id) => document.getElementById(id);
const editor = $('editor');
let active;
let selected;
let busy = false;
$('back').href = '/' + location.hash;

const nav = $('app-nav');
const columns = document.querySelector('.columns');
let revision = 0;
let rendered;
let failure = '';
let editorVersion = 0;

function synchronize() {
  revision++;
  const state = nav.dataset.projectState;
  if (state === 'switching' || state === 'error') clearFolder();
  columns.inert = busy || state !== 'ready';
  $('retry').hidden = state !== 'error';
  if (state !== 'ready') {
    $('message').textContent =
      state === 'error' ? '作業対象を確認できません。' : '作業対象を確認中…';
    return;
  }
  $('message').textContent = failure;
  failure = '';
  // フォーカス復帰時、同じ登録情報なら入力中の内容を維持する。
  if (JSON.stringify(rendered) !== JSON.stringify(snapshot)) {
    rendered = snapshot;
    render(snapshot);
  }
}

function resync() {
  document.dispatchEvent(new Event('ach:project-resync'));
}

async function verify(current, expected) {
  const data = await fetchProjects();
  if (current !== revision) return;
  if ((data.activeProjectId ?? '') !== expected) {
    resync();
    return;
  }
  return data;
}

async function run(fn) {
  if (busy || columns.inert || nav.dataset.projectState !== 'ready') return;
  const expected = selected?.id ?? '';
  if (nav.dataset.activeProjectId !== expected) return resync();
  const current = revision;
  busy = columns.inert = true;
  $('message').textContent = '';
  try {
    if ((await verify(current, expected)) && current === revision) await fn(current, expected);
  } catch (e) {
    if (current === revision) {
      failure = e.message;
      resync();
    }
  } finally {
    busy = false;
    columns.inert = nav.dataset.projectState !== 'ready';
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
        run(async (current, expected) => {
          const query = new URLSearchParams({ projectId: active.id, id: r.id });
          const trace = await api('/api/related?' + query);
          if ((await verify(current, expected)) && current === revision) renderTrace(trace);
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

function clearFolder() {
  editorVersion++;
  $('folder').textContent = $('picker-status').textContent = '';
}

editor.elements.namedItem('directory').oninput = clearFolder;
$('pick').onclick = (event) => {
  if (!event.isTrusted) return;
  const version = editorVersion;
  return run(async (_, expected) => {
    const status = $('picker-status');
    status.textContent = 'Windows でフォルダを選択してください。';
    try {
      const result = await api('/api/projects/pick-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedProjectId: expected }),
        signal: AbortSignal.timeout(130000),
      });
      // OS ダイアログからの復帰でもナビが再照合する。同じフォームの場合だけ待つ。
      while (version === editorVersion) {
        if (nav.dataset.projectState === 'loading') {
          await new Promise((resolve) =>
            nav.addEventListener('ach:project-state', resolve, { once: true }),
          );
          continue;
        }
        if (nav.dataset.projectState !== 'ready' || nav.dataset.activeProjectId !== expected)
          return;
        const current = revision;
        const data = await verify(current, expected);
        if (current !== revision) continue;
        if (!data || version !== editorVersion) return;
        if (result.cancelled) {
          status.textContent = '選択をキャンセルしました。';
          return;
        }
        const { directory, gitRoot } = result;
        editor.elements.namedItem('directory').value = directory;
        $('folder').textContent = [
          '選択先（登録候補） ' + directory,
          'Git ルート ' + (gitRoot ?? '確認できません（非 Git など）'),
          gitRoot === directory ? '' : '実装支援を使う場合は「Git ルートを確認して切替」を押してください。',
        ]
          .filter(Boolean)
          .join('\n');
        status.textContent = '';
        return;
      }
    } catch (error) {
      if (version !== editorVersion) return;
      status.textContent =
        error.status === 409 ? error.message : '選択できません。絶対パスを手入力してください。';
      resync();
    }
  });
};

$('select-git').onclick = (event) => {
  if (!event.isTrusted) return;
  const field = editor.elements.namedItem('directory');
  const directory = field.value;
  const version = editorVersion;
  return run(async (current, expectedProjectId) => {
    const valid = () => current === revision && version === editorVersion && field.value === directory;
    const post = (action, data) => api('/api/projects/git-' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...data, expectedProjectId }),
    });
    const target = await post('preview', { directory });
    if (!valid()) return;
    const init = target.gitRoot === null;
    const message = [
      '選択先「' + target.directory + '」',
      init ? 'Git 未管理です。このフォルダに git init で .git を作成します。コミットは行いません。'
        : 'Git ルート全体「' + target.gitRoot + '」が操作対象になります。',
      '「' + target.name + '」を' + (target.projectId ? '再利用' : '新規登録') + 'して切り替えます。編集中の設定は破棄されます。',
    ].join('\n');
    // 追加モジュールを配信しない旧サーバーではブラウザ標準の確認を使う。
    const { confirmSelection } = await import('./git-selection.js').catch(() => ({ confirmSelection: confirm }));
    if (!valid() || !(await confirmSelection(message, init)) || !valid()) return;
    if (!(await verify(current, expectedProjectId)) || !valid()) return;
    try {
      const result = await post('select', { ...target, confirmInit: init });
      const data = await verify(current, result.activeProjectId);
      if (!data || !valid()) return resync();
      if (data.gitRoot !== (target.gitRoot ?? target.directory)) return resync();
      rendered = undefined;
      showProjects(data);
      $('message').textContent = 'Git ルートに切り替えました。「' + data.gitRoot + '」';
    } finally {
      changes?.postMessage('refresh');
    }
  });
};

function edit(project) {
  clearFolder();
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

function render({ projects, activeProjectId }) {
  selected = projects.find((p) => p.id === activeProjectId);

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
  return run(async (current, expected) => {
    const body = JSON.stringify(data);
    if (new TextEncoder().encode(body).length > 4096)
      throw new Error(
        '変更内容が4096バイトを超えています。入力を短くするか、項目を分けて保存してください。',
      );
    let result;
    try {
      result = await api('/api/projects?' + new URLSearchParams({ expectedProjectId: expected }), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
    } finally {
      changes?.postMessage('refresh');
    }
    if (current !== revision) {
      resync();
      return;
    }
    const confirmed = await verify(current, result.activeProjectId ?? '');
    if (!confirmed || current !== revision) return;
    rendered = undefined;
    showProjects(confirmed);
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
nav.addEventListener('ach:project-state', synchronize);
synchronize();
