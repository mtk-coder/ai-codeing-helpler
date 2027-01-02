import { api } from '/static/api/client.js';
import { el } from '/static/utils/dom.js';
import { createPreview, createRenderer } from '/static/components/diagram.js';
import { createFold } from '/static/shared/fold.js';
import { mountVersions } from '/static/pages/design/versions.js';
import { guardPresses } from '/static/components/press-guard.js';
import { resolveScreen, route, screens } from '/static/layouts/routes.js';
import { mountGenerate } from '/static/pages/uml/generate.js';

const $ = (id) => document.getElementById(id);
const nav = $('app-nav').dataset;
const names = screens.get('/uml');
const keys = Object.keys(names);
const render = createRenderer();
const panels = new Map();
const changedProject = '作業中のプロジェクトが変わりました。再読み込みしてください。';
let target, stopped = false, loading = false;

function button(text, run, className) {
  const node = el('button', text, className);
  node.type = 'button';
  node.onclick = run;
  return node;
}
// 画面の確認中は終わるまで待つ。案件が変わっていたら、別案件へ保存・送信しない。
async function settled() {
  while (nav.projectState === 'loading')
    await new Promise((resolve) =>
      document.addEventListener('ach:project-state', resolve, { once: true }),
    );
  if (stopped || nav.projectState !== 'ready' || nav.activeProjectId !== target)
    throw Object.assign(new Error(changedProject), { status: 409 });
}
const fetchAll = () =>
  api('/api/uml?' + new URLSearchParams({ projectId: target }), { cache: 'no-store' });
async function fetchConnections() {
  try {
    const data = await api('/api/ai-settings?summary', { cache: 'no-store' });
    return { Codex: data.state === 'ready', Claude: data.claudeConfigured && !data.claudeRejected };
  } catch {
    return undefined;
  }
}
async function refresh() {
  await settled();
  const [data, connections] = await Promise.all([fetchAll(), fetchConnections()]);
  for (const panel of panels.values()) panel.generator.update(data, connections);
}

function createEntry(panel, row) {
  const { kind } = panel;
  const entry = { id: row?.id, revision: row?.revision, drawn: undefined, timer: undefined, busy: false };
  const form = el('form', undefined, 'uml-entry');
  form.noValidate = true;
  form.autocomplete = 'off';
  form.setAttribute('aria-label', kind.name + 'の登録');
  const title = el('input');
  title.type = 'text';
  title.maxLength = 200;
  const titleLabel = el('label', 'タイトル（任意）');
  titleLabel.append(title);
  const content = el('textarea');
  content.rows = 14;
  content.spellcheck = false;
  content.wrap = 'off';
  const contentLabel = el('label', '図の本文（Mermaid・任意）');
  contentLabel.append(content);
  const preview = createPreview(kind.name, render);
  const write = el('div');
  const template = button('ひな形を入力欄に入れる', () => {
    if (content.value.trim() && !confirm('入力中の図の本文を、ひな形で置き換えますか？')) return;
    entry.fill(kind.template);
  });
  write.append(titleLabel, contentLabel, template);
  const columns = el('div', undefined, 'uml-columns');
  const view = el('div');
  view.append(el('h3', 'プレビュー'), preview.box);
  columns.append(write, view);
  const message = el('p');
  message.setAttribute('role', 'status');
  message.tabIndex = -1;
  const conflict = el('div', undefined, 'uml-conflict');
  conflict.hidden = true;
  const save = el('button', '保存', 'primary');
  const remove = button('', () => erase());
  const actions = el('div', undefined, 'actions');
  actions.append(save, remove);
  const past = el('div');
  form.append(columns, message, conflict, actions, past);

  // 保存済みの値を既定値に置くと、共通ナビの未保存の確認にもそのまま使える。
  function commit(saved) {
    entry.id = saved?.id;
    entry.revision = saved?.revision;
    title.defaultValue = saved?.title ?? '';
    content.defaultValue = (saved?.content ?? '').replace(/\r\n?/g, '\n');
    // 図は多くなり得るため、過去の版は開いたときに読む。
    mountVersions(past, saved, {
      projectId: target,
      api,
      current: () => !stopped && nav.projectState === 'ready' && nav.activeProjectId === target,
      eager: false,
    });
  }
  function reset(saved) {
    commit(saved);
    title.value = title.defaultValue;
    content.value = content.defaultValue;
  }
  const dirty = () => title.value !== title.defaultValue || content.value !== content.defaultValue;
  function label() {
    remove.textContent = entry.id ? '図を削除' : '入力を消す';
    remove.disabled = entry.busy || (!entry.id && !dirty());
    save.disabled = entry.busy;
  }
  function draw() {
    clearTimeout(entry.timer);
    const key = JSON.stringify([title.value, content.value]);
    if (form.hidden || panel.section.hidden || entry.drawn === key) return;
    entry.drawn = key;
    preview.show(content.value, { types: kind.types, title: title.value });
  }
  function saved() {
    if (!dirty()) form.dispatchEvent(new document.defaultView.Event('ach:saved', { bubbles: true }));
  }
  form.oninput = () => {
    message.textContent = '';
    clearTimeout(entry.timer);
    entry.timer = setTimeout(draw, 300);
    label();
    panel.show();
  };
  async function send(body) {
    await settled();
    return api('/api/uml', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: target, ...body }),
    });
  }
  async function run(text, task) {
    if (entry.busy) return;
    entry.busy = true;
    conflict.hidden = true;
    message.textContent = text;
    label();
    try {
      await task();
    } catch (error) {
      await explain(error);
    } finally {
      entry.busy = false;
      label();
      panel.show();
    }
  }
  // 別の画面の変更と重なったときは、どちらも消さずに並べて選べるようにする。
  async function explain(error) {
    message.textContent = error.status
      ? error.message + ' 入力は残しています。'
      : '保存結果を確認できません。入力は残しています。再読み込みの前に内容を控えてください。';
    if (error.status !== 409 || !entry.id || error.message === changedProject) return;
    let latest;
    try {
      latest = (await fetchAll()).diagrams.find((d) => d.id === entry.id);
    } catch {
      return;
    }
    if (latest?.revision === entry.revision) return;
    const choices = el('div', undefined, 'actions');
    if (latest) {
      const pre = el('pre', latest.content || '（空）');
      pre.tabIndex = 0;
      conflict.replaceChildren(
        el('h3', '別の画面で保存された内容'),
        el('p', 'タイトル　' + (latest.title || '（なし）')),
        pre,
      );
      choices.append(
        button('保存済みの内容を読み込む', () => {
          if (!confirm('この画面の入力を消して、保存済みの内容を読み込みますか？')) return;
          reset(latest);
          conflict.hidden = true;
          message.textContent = '保存済みの内容を読み込みました。';
          saved();
          label();
          panel.show();
          draw();
        }),
        button('この入力で上書き保存', () => {
          entry.revision = latest.revision;
          store();
        }),
      );
    } else {
      conflict.replaceChildren(el('h3', 'この図は別の画面で削除されました'));
      choices.append(
        button('新しい図として保存', () => {
          commit();
          store();
        }),
        button('この入力を閉じる', () => {
          if (confirm('この画面の入力を消しますか？')) panel.remove(entry);
        }),
      );
    }
    conflict.append(choices);
    conflict.hidden = false;
  }
  const store = () =>
    run('保存しています…', async () => {
      const sent = { title: title.value, content: content.value };
      const row = await send({
        ...(entry.id
          ? { action: 'update', id: entry.id, revision: entry.revision }
          : { action: 'create', kind: kind.key }),
        ...sent,
      });
      commit(row);
      if (title.value === sent.title) title.value = row.title;
      saved();
      message.textContent =
        '保存しました。' + (sent.content.trim() ? '' : '図の本文が空なので、表示は「未登録」のままです。');
    });
  function erase() {
    const question = entry.id
      ? 'この図を削除しますか？過去の版も消え、元に戻せません。基準の版などの記録に使った版は残ります。記録を読めず、どの版を使ったか分からないときは、過去の版をすべて残します。'
      : 'この入力を消しますか？';
    if (!confirm(question)) return;
    if (!entry.id) return panel.remove(entry);
    run('削除しています…', async () => {
      await send({ action: 'delete', id: entry.id, revision: entry.revision });
      panel.remove(entry, '図を削除しました。');
    });
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    store();
  };
  Object.assign(entry, {
    form,
    dirty,
    draw,
    message,
    values: () => ({ title: title.value, content: content.value }),
    registered: () => Boolean(entry.id && content.defaultValue.trim()),
    fill(text) {
      content.value = text;
      content.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
      draw();
      content.focus();
    },
  });
  reset(row);
  label();
  return entry;
}

function createPanel(key) {
  const tab = el('a');
  tab.id = 'uml-tab-' + key;
  tab.dataset.screen = key;
  tab.href = route('/uml', key) + location.hash;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', 'uml-panel-' + key);
  const section = el('section');
  section.id = 'uml-panel-' + key;
  section.dataset.panel = key;
  section.setAttribute('role', 'tabpanel');
  section.setAttribute('aria-labelledby', tab.id);
  const list = el('div', undefined, 'uml-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', names[key] + 'の一覧');
  // 閉じていても、表示中の図と未保存の有無は見出しに残す。入力欄とエラーは外に置く。
  const fold = createFold('uml-' + key, '図の一覧');
  fold.element.append(list);
  const forms = el('div');
  const panel = { key, tab, section, entries: [], current: undefined, kind: undefined };
  const open = (entry) => {
    panel.current = entry;
    for (const item of panel.entries) item.form.hidden = item !== entry;
    panel.show();
    entry.draw();
  };
  const more = button('＋ 図を追加', () => {
    const blank = panel.entries.find((entry) => !entry.id && !entry.dirty());
    open(blank ?? add());
    panel.current.form.querySelector('input').focus();
  });
  function add(row) {
    const entry = createEntry(panel, row);
    entry.item = button('', () => open(entry));
    entry.form.hidden = true;
    panel.entries.push(entry);
    forms.append(entry.form);
    return entry;
  }
  panel.show = () => {
    const registered = panel.entries.filter((entry) => entry.registered()).length;
    const state = panel.generator?.state();
    // 共通ナビが、ページを移る前に失われることを確認する。
    section.toggleAttribute('data-unfinished', ['sending', 'review'].includes(state));
    const notes = [
      registered ? '登録済み ' + registered + '件' : '未登録',
      ...(panel.entries.some((entry) => entry.dirty()) ? ['未保存'] : []),
      ...(['preparing', 'sending'].includes(state) ? ['作成中'] : []),
      ...(['confirm', 'review', 'notice'].includes(state) ? ['確認待ち'] : []),
    ];
    const text = notes.join('・');
    if (tab.lastChild?.textContent !== text) tab.replaceChildren(el('span', names[key]), ' ', el('small', text));
    if (!panel.kind) return;
    for (const [index, entry] of panel.entries.entries()) {
      const { title } = entry.values();
      const name =
        (title.trim() || '図 ' + (index + 1)) +
        (entry.id ? (entry.registered() ? '' : '（本文なし）') : '（新規）') +
        (entry.dirty() ? '・未保存' : '');
      if (entry.item.textContent !== name) entry.item.textContent = name;
      entry.item.setAttribute('aria-pressed', String(entry === panel.current));
    }
    const unsaved = panel.entries.filter((entry) => entry.dirty()).length;
    const shown = panel.entries.indexOf(panel.current);
    fold.count.textContent = panel.entries.length + '件';
    // 長い名前は省略表示にする。全文はタイトルの入力欄、一覧のボタン、ポインターを合わせた案内で読める。
    const title = shown < 0 ? '' : panel.current.values().title.trim() || '図 ' + (shown + 1);
    const current = el('span', title && '表示中 ' + title, 'uml-current');
    current.title = title;
    fold.note.replaceChildren(
      ...(title ? [current] : []),
      ...(unsaved ? [el('span', (title && '・') + '未保存 ' + unsaved + '件')] : []),
    );
    fold.note.classList.toggle('attention', unsaved > 0);
    // 入力のたびに作り直すと、別のボタンに入れ替わったとみなされて直後の押下が無視される。
    const items = panel.entries.map((entry) => entry.item);
    if (items.length === list.children.length && items.every((item, i) => item === list.children[i]))
      return;
    const focused = list.contains(document.activeElement) ? document.activeElement : undefined;
    list.replaceChildren(...items);
    if (focused) (list.contains(focused) ? focused : list.firstChild).focus();
  };
  panel.remove = (entry, text = '') => {
    entry.form.remove();
    panel.entries = panel.entries.filter((item) => item !== entry);
    if (!panel.entries.length) add();
    open(panel.entries[0]);
    panel.current.message.textContent = text;
    if (!section.hidden) panel.current.message.focus();
  };
  panel.load = (data) => {
    panel.kind = data.kinds.find((kind) => kind.key === key);
    const { kind } = panel;
    panel.generator = mountGenerate(kind, {
      render,
      refresh,
      draft: () => panel.current.values(),
      changed: () => panel.show(),
      // 既定では入力済みの欄を使わない。置き換えるのは利用者が選び、確認したときだけ。
      adopt(text, replace) {
        const filled = panel.current.values().content.trim();
        if (filled && replace && !confirm('表示中の入力を、作成された図で置き換えますか？')) return false;
        if (filled && !replace) open(panel.entries.find((e) => !e.id && !e.dirty()) ?? add());
        panel.current.fill(text);
        return true;
      },
    });
    for (const row of data.diagrams) if (row.kind === key) add(row);
    if (!panel.entries.length) add();
    section.append(el('h2', kind.name));
    if (kind.note) section.append(el('p', kind.note, 'uml-note'));
    section.append(fold.element, more, forms, panel.generator.box);
    open(panel.entries[0]);
  };
  tab.onclick = (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    select(key);
  };
  tab.onkeydown = (event) => {
    const index = keys.indexOf(key);
    const next = {
      ArrowRight: index + 1,
      ArrowLeft: index - 1,
      Home: 0,
      End: keys.length - 1,
    }[event.key];
    if (event.key === ' ') {
      event.preventDefault();
      return select(key);
    }
    if (next === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    const moved = keys[(next + keys.length) % keys.length];
    select(moved);
    panels.get(moved).tab.focus();
  };
  panel.show();
  return panel;
}

// 切替は共通ナビに任せ、URL・履歴・表題をほかの画面内の切替と同じに保つ。
function select(key) {
  document.dispatchEvent(new document.defaultView.CustomEvent('ach:workflow', { detail: key }));
}
function showPanel(screen) {
  if (screen === null) return;
  const key = screen || keys[0];
  for (const panel of panels.values()) {
    const active = panel.key === key;
    panel.section.hidden = !active;
    panel.tab.setAttribute('aria-selected', String(active));
    panel.tab.tabIndex = active ? 0 : -1;
    if (active) panel.tab.setAttribute('aria-current', 'page');
    else panel.tab.removeAttribute('aria-current');
  }
  panels.get(key).current?.draw();
}

guardPresses($('workspace'));
for (const key of keys) panels.set(key, createPanel(key));
$('uml-tabs').append(...[...panels.values()].map((panel) => panel.tab));
$('uml-panels').append(...[...panels.values()].map((panel) => panel.section));
showPanel(resolveScreen('/uml', new URLSearchParams(location.search)));
document.addEventListener('ach:screen', ({ detail }) => showPanel(detail));
$('projects').href = '/projects' + location.hash;
$('reload').onclick = () => location.reload();

function stop(message) {
  stopped = true;
  $('project').textContent = '';
  $('workspace').hidden = true;
  $('status').textContent = message;
  $('projects').hidden = $('reload').hidden = false;
}
async function sync() {
  if (stopped || loading || nav.projectState === 'loading') return;
  if (nav.projectState !== 'ready') {
    // 切替・一時的な取得失敗では入力を残す。保存と生成は settled が止める。
    if (target === undefined && nav.projectState === 'error')
      stop('作業対象を確認できません。起動時の URL から開き直してください。');
    return;
  }
  if (target !== undefined) {
    if (nav.activeProjectId !== target) return stop(changedProject);
    // 別のタブで変えた Tool設定と接続状態を反映する。
    refresh().catch(() => {});
    return;
  }
  if (!nav.activeProjectId) return stop('プロジェクトを選択してください。');
  target = nav.activeProjectId;
  loading = true;
  try {
    const [data, connections] = await Promise.all([fetchAll(), fetchConnections()]);
    await settled();
    for (const panel of panels.values()) {
      panel.load(data);
      panel.generator.update(data, connections);
    }
    $('project').textContent = data.name ?? '';
    $('status').textContent = '';
    $('workspace').hidden = false;
    showPanel(resolveScreen('/uml', new URLSearchParams(location.search)));
  } catch (error) {
    stop(error.status ? error.message : '読み込みに失敗しました。接続を確認してください。');
  } finally {
    loading = false;
  }
}
document.addEventListener('ach:project-state', sync);
document.defaultView.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});
sync();
