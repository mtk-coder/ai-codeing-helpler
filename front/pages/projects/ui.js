import { buttonRow, el } from '/static/utils/dom.js';
import { api } from '/static/api/client.js';
import { bindFold, reveal } from '/static/shared/fold.js';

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

for (const name of ['list', 'records', 'links']) bindFold($(name + '-fold'), 'projects-' + name);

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
    const refreshing = !!rendered;
    rendered = snapshot;
    render(snapshot, refreshing);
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
    const latest = await verify(current, expected);
    if (latest && current === revision) await fn(current, expected, latest);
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
    ...records.map((r, index) => {
      const item = button(r.title || '関連を表示', () =>
        run(async (current, expected) => {
          const query = new URLSearchParams({ projectId: active.id, id: r.id });
          const trace = await api('/api/related?' + query);
          if ((await verify(current, expected)) && current === revision) renderTrace(trace);
        }),
      );
      const detail = el('small', [r.status, r.id].filter(Boolean).join(' ・ '));
      return buttonRow(item, 'record-detail-' + index, detail);
    }),
  );
  $('records-count').textContent = records.length + '件';
  if (!records.length) $('records').textContent = '登録された資料や作業はありません。';
  const items = links.map((l) => [l.fromId, l.relation, l.toId]);
  for (const r of records)
    for (const id of r.specIds ?? []) if (id !== r.id) items.push([id, '仕様の対象', r.id]);
  $('links-count').textContent = items.length + '件';
  $('links').replaceChildren(
    ...items.map((parts) => {
      const li = document.createElement('li');
      li.textContent = parts.join(' → ');
      return li;
    }),
  );
}

let setup;
let setupVersion = 0;
let setupKey;
function settingsKey(project) {
  return JSON.stringify([project?.id, project?.defaults ?? {}]);
}

async function configure(project) {
  const key = settingsKey(project);
  if (key === setupKey) return;
  setupKey = key;
  const version = ++setupVersion;
  setup?.dispose();
  setup = undefined;
  $('setup').replaceChildren();
  const hint = $('setup-hint');
  if (!project) {
    hint.textContent = '登録して切り替えると、仕様書・観点表・規約を設定できます。';
    return;
  }
  hint.textContent = '資料を読み込み中…';
  try {
    const { mountSetup } = await import('./setup.js');
    if (version !== setupVersion) return;
    hint.textContent =
      '既存の資料を選ぶか、新しい資料を作成してください。最後に「初期設定を保存」を押します。';
    setup = mountSetup($('setup'), project, (operation) =>
      run(async (current, expected, latest) => {
        if (expected !== project.id || version !== setupVersion) return;
        const fresh = latest.projects.find((p) => p.id === expected);
        if (settingsKey(fresh) !== setupKey)
          throw new Error('初期設定が変更されました。内容を確認してください。');
        if (Array.from(editor.elements).some((el) => el.name && el.value !== el.defaultValue))
          throw new Error('先に登録情報の変更を保存してください。');
        const check = async () => !!(await verify(current, expected)) && current === revision;
        const saved = await operation(check, (data) =>
          postProject(data, expected, project.defaults, current),
        );
        if (saved && version === setupVersion) {
          project = { ...project, defaults: saved };
          setupKey = settingsKey(project);
        }
        changes?.postMessage('refresh');
        resync();
      }),
    );
  } catch {
    if (version !== setupVersion) return;
    hint.textContent =
      '初期設定フォームを読み込めません。各画面で資料を作成し、詳細設定で指定できます。';
  }
}

$('reload-defaults').onclick = () => {
  if (confirm('下書きと未保存の選択を破棄して最新の設定を読み込みますか？')) location.reload();
};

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

function unsavedProject() {
  return Array.from(editor.elements).some((field) => field.name && field.value !== field.defaultValue);
}
document.addEventListener('ach:before-leave', (event) => {
  if ((unsavedProject() || setup?.hasDraft()) && !confirm('保存していない入力を破棄しますか？'))
    event.preventDefault();
});

function edit(project) {
  $('defaults-conflict').hidden = true;
  clearFolder();
  active = project;
  $('heading').textContent = project ? '作業中のプロジェクト' : '新規登録';
  $('identity').textContent = project?.id ?? '';
  for (const key of ['name', 'directory', 'language', 'framework'])
    editor.elements.namedItem(key).value = project?.[key] ?? '';
  editor.elements.namedItem('defaults').value = JSON.stringify(project?.defaults ?? {}, null, 2);
  for (const el of editor.elements) if (el.name) el.defaultValue = el.value;
  configure(project);
  $('save').textContent = project ? '変更を保存' : '登録して切替';
  $('remove').hidden = $('trace').hidden = !project;
  $('cancel').hidden = !!project || !selected;
  renderTrace(project ?? { records: [] });
}

function render({ projects, activeProjectId }, refreshing) {
  selected = projects.find((p) => p.id === activeProjectId);

  $('hint').textContent = !projects.length
    ? 'まだ登録がありません。'
    : selected
      ? '名前を選ぶと作業対象が切り替わります。'
      : '作業対象を選択してください。';
  $('list-count').textContent = projects.length + '件';
  $('list-note').textContent = selected ? '選択中 ' + selected.name : '';
  $('list').replaceChildren(
    ...projects.map((p, index) => {
      const item = button(p.name, () => submit({ action: 'switch', id: p.id }));
      const folder = el('small', [p.directory, p.id].filter(Boolean).join(' ・ '));
      item.setAttribute('aria-label', p.name);
      item.setAttribute('aria-current', String(p.id === activeProjectId));
      return buttonRow(item, 'project-detail-' + index, folder);
    }),
  );
  // 自動再取得で下書きの基準を新しい設定に付け替えない。保存後の明示的な再描画は除く。
  if (refreshing && !active && unsavedProject()) return;
  if (refreshing && active && active.id === selected?.id) {
    const changed = setupKey !== settingsKey(selected);
    if (unsavedProject() || (changed && setup?.hasDraft())) {
      $('defaults-conflict').hidden = !changed;
      return;
    }
  }
  edit(selected);
}

// 登録情報と初期設定で同じUTF-8上限を使う。更新時のID欄は両端の波括弧を除き、区切りのカンマを含める。
export function projectBody(data) {
  const body = JSON.stringify(data);
  const encoder = new TextEncoder();
  const extra =
    data.action === 'update' && typeof data.id === 'string' && data.id
      ? encoder.encode(JSON.stringify({ id: data.id })).length - 1
      : 0;
  if (encoder.encode(body).length > 16777216 + extra)
    throw new Error(
      '変更内容が16 MiB（16777216バイト、更新時の発行ID欄を除く）を超えています。入力を短くするか、項目を分けて保存してください。',
    );
  return body;
}

async function postProject(data, expected, baseline, current) {
  const body = projectBody(data);
  const query = new URLSearchParams({ expectedProjectId: expected });
  if (data.action === 'update' && Object.hasOwn(data, 'defaults')) {
    const bytes = new TextEncoder().encode(JSON.stringify(baseline ?? {}));
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    query.set(
      'expectedDefaultsHash',
      Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join(''),
    );
    if (current !== revision) throw new Error('作業対象を再確認してください。');
  }
  return api('/api/projects?' + query, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
}

function submit(data) {
  return run(async (current, expected) => {
    let result;
    try {
      result = await postProject(data, expected, active?.defaults, current);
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
    reveal(editor.elements.namedItem('defaults'));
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
