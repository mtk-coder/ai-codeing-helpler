import { api as request } from '/static/api/client.js';
import { bindFold, createFold, entryFolds } from '/static/shared/fold.js';
import { stateOf, statusBadge } from '/static/shared/task-status.js';

const $ = (id) => document.getElementById(id);
const nav = $('app-nav');
const endpoint = '/api/ai-rules/instructions';
const chatEndpoint = endpoint + '?chat';
const statuses = {
  compared: '意味照合済み',
  success: '成功',
  failed: '送信失敗（接続先がリクエストを拒否しました）',
  invalid: '応答を検証できません',
  pending: '送信中または結果不明',
  unknown: '通信中断またはタイムアウトで結果不明',
};
const failures = {
  empty: '回答本文が空です。',
  format: '必要な応答形式と一致しません。',
  fields: '必須項目が不足しているか、形式が異なります。',
  evidence: '仕様・観点表との照合結果や根拠の参照が不正です。',
  patch: '選択案と差分、変更理由、根拠の対応を検証できません。',
  stale: '対象または仕様の版が変わり、回答を使用できません。',
  scope:
    '許可していない新規ファイル、または対象外のファイルを含むため拒否しました。必要なら「新規ファイルの追加を許可」か影響範囲を見直して再照合してください。',
  hidden:
    '回答は届きましたが、認証値や内部ログに似た記述があるため、このアプリが本文を非表示にしました。AI の拒否ではありません。値を含めず説明だけを答えるよう依頼文を直してください。',
  refused:
    'AI の提供元が、この依頼への回答を見送りました。アプリや接続の故障ではありません。直したい箇所、防ぎたい問題、対象ファイルを具体的に書き直してください。',
  truncated:
    '回答が長さの上限に達し、途中で終わりました。対象ファイルを減らすか、依頼を分けてください。',
};
// 接続先が受け付けなかったときの原因と次の操作。エラー本文は受け取らない。
const rejections = {
  auth: 'API キーが無効です。AI接続設定でキーを設定し直してください。',
  billing: '支払い設定または残高に問題があります。Claude Console の請求を確認してください。',
  permission: 'この API キーには利用権限がありません。Claude Console でキーの権限を確認してください。',
  model: '指定のモデルを利用できません。Claude Console で利用できるモデルを確認してください。',
  size: '送信内容が大きすぎます。対象ファイルや資料を減らしてください。',
  rate: '利用量の上限に達しています。時間をおくか、Claude Console で上限を確認してから送り直してください。',
  overloaded: '接続先が混雑しています。時間をおいて送り直してください。',
  request:
    '接続先が依頼を受け付けませんでした。Claude Console で支出上限を確認し、対象や資料を減らしてください。',
};
const interruptions = {
  timeout: '時間内に回答が届きませんでした。対象を減らすか、依頼を分けると短くなります。',
  network: '接続先と通信できませんでした。ネットワークを確認してください。',
  server: '接続先で障害が発生しています。時間をおいてください。',
};
function outcome(result) {
  const status = statuses[result.status] ?? '結果不明';
  if (result.status !== 'invalid') {
    const reason = { failed: rejections, unknown: interruptions }[result.status]?.[result.failure];
    return status + (reason ? '。' + reason : '');
  }
  // 回答が届かなかった、または表示しない理由が明確なら、検証の失敗とは分けて伝える。
  if (['refused', 'truncated', 'hidden'].includes(result.failure)) return failures[result.failure];
  return (
    status +
    '。' +
    (failures[result.failure] ?? '応答形式または受信内容を確認できません。本文は取得できません。')
  );
}
function unverified(entry, text) {
  if (!text) return;
  const details = node('details', '');
  details.className = 'fold';
  details.append(
    node('summary', '未検証の回答を見る'),
    node('small', '閲覧専用。再送や変更は行いません。'),
  );
  details.ontoggle = () => {
    details.querySelector('pre')?.remove();
    if (details.open && entry.isConnected) details.append(node('pre', text));
  };
  entry.append(details);
}
let lastFailure;
const checked = (id) => [...$(id).querySelectorAll('input:checked')].map((i) => i.value);
const notice = (text) => ($('status').textContent = text);
// 案内は操作したボタンから離れた位置に出るため、見える位置へ移す。
// フォーカスだけでは、一部が見えている長い案内の続きが画面の外に残る。
function showUnsettled(text) {
  notice(text);
  $('status').tabIndex = -1;
  $('status').focus();
  $('status').scrollIntoView?.({ block: 'nearest' });
}
const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
// 画面復帰の再確認中は共通ナビの案件 ID が空になる。表示中の案件を対象として扱う。
let hold;
const scope = () => ({
  projectId: nav.dataset.activeProjectId || (hold ? active?.projectId : ''),
  taskId: $('task').value,
});
const sending = new Map();
const deliveryKey = () => JSON.stringify([scope(), consulting]);
let generation = 0,
  selection = 0,
  dispose,
  active,
  settings,
  outgoing,
  selectedId,
  followId,
  manual = false;

const consultEndpoint = endpoint + '?consult';
let consulting = true;
let disabledTools = [];
let optionalTools = [];
let view = document.body.dataset.view;
let transcript = [];
let analyzed = [];
let historyData;
let recheckId = 0;
let interrupted = false;
let shown = {};
const modes = node('div', '');
modes.className = 'bar';
const ask = node('button', '質問・相談');
const implement = node('button', '実装依頼');
ask.id = 'consult';
implement.id = 'implement';
const progress = node('small', '');
progress.id = 'progress';
modes.append(ask, implement, progress);
$('history-fold').before(modes);
for (const name of ['history', 'targets', 'rules']) bindFold($(name + '-fold'), 'chat-' + name);
const historyFold = entryFolds();
// 閉じている間に増えた記録は、見出しに件数を出す。開いたら既読として消す。
let seen;
let unscrolled = false;
function summarizeHistory() {
  const list = $('history');
  const size = list.querySelectorAll(':scope > article').length;
  const stopped = list.querySelectorAll(':scope > [data-attention]').length;
  if (seen === undefined || $('history-fold').open || size < seen) seen = size;
  $('history-count').textContent = size + '件';
  $('history-note').textContent = [
    size > seen && '新しい記録 ' + (size - seen) + '件',
    stopped && '要確認 ' + stopped + '件',
  ]
    .filter(Boolean)
    .join('・');
}
$('history-fold').addEventListener('toggle', () => {
  if (!$('history-fold').open) return;
  summarizeHistory();
  // 閉じている間に描いた履歴は、開いたときに最新の記録まで送る。
  if (unscrolled) $('history').scrollTop = $('history').scrollHeight;
  unscrolled = false;
});
const implementation = node('div', '');
const heading = $('targets-fold').previousElementSibling;
for (let item = heading; item;) {
  const next = item.nextSibling;
  implementation.append(item);
  item = next;
}
const impactPanel = $('analyze').closest('[data-panel="impact"]');
const chatPanel = $('scope').querySelector('[data-panel="chat"]') ?? $('scope');
chatPanel.append(implementation);
const guide = node('button', '影響分析へ');
guide.onclick = () => {
  document.dispatchEvent(new CustomEvent('ach:workflow', { detail: 'impact' }));
  impactFold.element.open = true;
  $('files').focus();
};
$('missing').after(guide);

const extras = node('details', '');
extras.id = 'extras';
// 機密か判断できない記述があるときだけ表示する。値は受け取らず、場所と語だけを示す。
const doubts = node('section', '');
doubts.id = 'doubts';
doubts.tabIndex = -1;
doubts.hidden = true;
let doubtful = false;
$('confirmation').before(doubts);
function showDoubts({ cautions: rows, moreCautions: more }, action) {
  const list = node('ul', '');
  for (const { place, line, name } of rows)
    list.append(node('li', place + '　' + line + '行目　「' + name + '」の近く ●●●●'));
  if (more) list.append(node('li', 'ほかに' + more + '件あります。'));
  doubts.replaceChildren(
    node('h3', '送信前に確認してください'),
    node(
      'p',
      'パスワードやキーの値かどうかを判断できない記述があります。機密であれば伏せ字にするか、資料の選択を外してください。',
    ),
    list,
    action,
  );
  doubts.hidden = false;
}

const count = node('summary', '');
const badge = node('span', '');
badge.className = 'fold-count';
const included = node('small', '');
included.setAttribute('aria-live', 'polite');
const extrasTitle = node('b', '一緒に送信する内容');
extrasTitle.className = 'fold-title';
const extrasNote = node('span', '');
extrasNote.className = 'fold-note attention';
count.append(extrasTitle, badge, extrasNote, included);
const sources = node('div', '');
sources.id = 'sources';
const detail = node('pre', '');
detail.id = 'materials';
detail.setAttribute('aria-live', 'polite');
const clear = node('button', '全て解除');
const sourceNotice = node('small', '');
const fileFold = sourceFold('追跡ファイル');
const fileSection = fileFold.element;
const impactFold = createFold('chat-impact-files', '分析する追跡ファイル');
for (const fold of [fileFold, impactFold]) fold.note.classList.add('attention');
extras.append(
  count,
  sourceNotice,
  sources,
  fileSection,
  clear,
  node('h3', '送信する添付本文'),
  detail,
);

bindFold(extras, 'chat-extras', false);

// 種類ごとの欄も開閉できる。閉じていても選択中の件数は見出しに残す。
function sourceFold(kind) {
  const fold = createFold('chat-' + kind, kind);
  fold.element.dataset.kind = kind;
  fold.label.prepend(groupIcon(kind));
  return fold;
}
function groupIcon(kind) {
  const paths = {
    仕様変更: 'M4 7h16M4 17h16M15 2l5 5-5 5M9 12l-5 5 5 5',
    対応表: 'M3 4h18v16H3z M9 4v16 M3 10h18',
    次の作業: 'M3 12h18m-7-7 7 7-7 7',
    タスク: 'M5 3h14v18H5z M8 11l3 3 5-6',
    設計書: 'M3 4h18v16H3z M10 4v16 M10 11h11',
    仕様書: 'M5 3h14v18H5z M9 8h6 M9 12h6 M9 16h4',
    観点表: 'M4 5h3v3H4z M10 6h10 M4 11h3v3H4z M10 12h10 M4 17h3v3H4z M10 18h10',
    規約: 'M12 2l8 4v6q0 6-8 10-8-4-8-10V6z M8 11l3 3 5-6',
    工程: 'M4 4h6v6H4z M14 14h6v6h-6z M7 10v7h7',
    追跡ファイル: 'M2 5h7l2 3h11v12H2z',
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[kind]);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.append(path);
  return svg;
}

// 集計と提案は実装操作そのもので内容が変わる。実装依頼では版を固定できる資料だけを示す。
const consultOnly = ['仕様変更', '対応表', '次の作業', '工程'];
let sourceItems = [];
let sourceTask;
// 表示中の案件のタスクの状態。一覧を作り直すたびに置き換え、前の案件の値を残さない。
let taskStates = new Map();
const finished = (id) => taskStates.get(id) === 'done';
// タスクは選んだものだけを並べる。ほかは候補欄から1件ずつ加える。
const taskPicker = node('div', '');
taskPicker.id = 'task-picker';
const taskNote = node('p', '');
taskNote.id = 'task-note';
const taskChoice = Object.assign(document.createElement('select'), { id: 'task-choice' });
const addTask = Object.assign(node('button', '追加'), { id: 'add-task', type: 'button' });
const taskLabel = node('label', '追加するタスク');
const taskHint = Object.assign(node('small', ''), { id: 'task-hint' });
taskHint.setAttribute('aria-live', 'polite');
taskLabel.append(taskChoice);
taskPicker.append(taskLabel, addTask, taskHint);
function showChoice() {
  addTask.disabled = !taskChoice.value;
  taskHint.textContent = taskChoice.value
    ? 'まだ追加していません。「追加」を押すと送信内容に加わります。'
    : '';
}
// 候補を選んだだけでは送信内容も確認表示も変わらない。「追加」で初めて反映する。
taskPicker.oninput = (event) => {
  event.stopPropagation();
  showChoice();
};
const taskBoxes = () => [...sources.querySelectorAll('[data-kind="タスク"] input')];
addTask.onclick = () => {
  const box = taskBoxes().find((item) => item.value === taskChoice.value);
  if (!box || box.checked) return;
  box.checked = true;
  box.dispatchEvent(new window.Event('input', { bubbles: true }));
  box.focus();
};
function showSelected() {
  for (const group of sources.querySelectorAll('[data-kind]')) {
    const boxes = [...group.querySelectorAll('input')];
    const size = boxes.filter((box) => box.checked).length;
    const count = group.querySelector('.fold-count');
    count.textContent = group.dataset.kind === 'タスク' ? size + '件を選択中' : size + ' / ' + boxes.length + '件';
    count.classList.toggle('included', size > 0);
  }
  const boxes = taskBoxes();
  if (!boxes.length) return;
  for (const box of boxes) box.closest('label').hidden = !box.checked;
  const previous = taskChoice.value;
  // 完了したタスクは候補から外す。対象にしているタスクだけは、解除しても選び直せる。
  const rest = boxes
    .filter((box) => !box.checked && (box.value === sourceTask.id || !finished(box.value)))
    .sort((a, b) => (b.value === sourceTask.id) - (a.value === sourceTask.id));
  taskChoice.replaceChildren(
    new window.Option('選んでください', ''),
    ...rest.map(
      (box) =>
        new window.Option(
          (box.value === sourceTask.id ? '現在のタスク · ' : '') +
            box.dataset.title +
            ' · ' +
            box.value +
            (finished(box.value) ? '（完了）' : ''),
          box.value,
        ),
    ),
  );
  if (rest.some((box) => box.value === previous)) taskChoice.value = previous;
  showChoice();
  taskPicker.hidden = !rest.length;
  const empty = boxes.every((box) => !box.checked);
  taskNote.hidden = !empty;
  taskNote.textContent = empty
    ? (consulting
        ? 'タスクは選択していません。'
        : '追加で送るタスクは選択していません。現在のタスクは依頼に含まれます。') +
      (rest.length ? '加える場合は、下の欄で選んで「追加」を押してください。' : '')
    : '';
}
function renderSources(items, task, same) {
  sourceItems = items;
  sourceTask = task;
  const selected = same ? checked('sources') : [];
  sources.replaceChildren();
  const tools = {
    仕様変更: 'analyze_spec_change',
    対応表: 'check_traceability',
    次の作業: 'suggest_next_task',
    タスク: 'get_task',
    仕様書: 'search_spec',
    設計書: 'search_design',
    観点表: 'get_viewpoints',
    規約: 'get_rules',
    工程: 'check_phase_gate',
  };
  const groups = new Map();
  for (const { id, kind, title } of items) {
    if (!Object.hasOwn(tools, kind) || disabledTools.includes(tools[kind])) continue;
    if (!consulting && consultOnly.includes(kind)) continue;
    if (!groups.has(kind)) {
      const group = sourceFold(kind).element;
      groups.set(kind, group);
      if (kind === 'タスク') {
        group.append(taskNote, taskPicker);
        sources.prepend(group);
      } else sources.append(group);
    }
    const current =
      kind === 'タスク' &&
      id === task.id &&
      typeof id === 'string' &&
      id.startsWith('TASK-') &&
      typeof title === 'string' &&
      title.trim() &&
      title === task.title;
    const row = node('label', '');
    const box = Object.assign(document.createElement('input'), {
      type: 'checkbox',
      value: id,
      checked: same ? selected.includes(id) : consulting && current,
    });
    const caption = node('span', '');
    caption.append(node('b', title), node('small', (current ? '現在のタスク · ' : '') + id));
    box.dataset.name = kind + '「' + title + '」';
    box.dataset.title = title;
    row.append(box, caption);
    if (kind === 'タスク') {
      if (taskStates.has(id)) row.append(statusBadge(taskStates.get(id)));
      taskNote.before(row);
    } else groups.get(kind).append(row);
  }
  showSelected();
}

function summarizeExtras(state = '') {
  const names = [...sources.querySelectorAll('input:checked')].map((box) => box.dataset.name);
  names.push(...files.attachments());
  badge.textContent = names.length + '件';
  badge.classList.toggle('included', names.length > 0);
  included.textContent = names.length
    ? state + names.join('、')
    : consulting
      ? '質問のみを送信'
      : '追加の資料なし（タスク・仕様の抜粋・規約・対象ファイルは送信内容に含みます）';
  clear.disabled = !names.length;
  showSelected();
}
$('request').parentElement.after(extras);
let inspection = 0,
  materials = '';
const noMaterials = () =>
  consulting ? '質問だけを送信します。' : '追加の資料は送信しません。';
function attachments() {
  return {
    ...scope(),
    selectionRevision: active?.revision,
    toolRevision: active?.toolRevision,
    sourceIds: checked('sources'),
    targetPaths: files.attachments(),
  };
}
function resetExtras() {
  inspection++;
  materials = '';
  detail.textContent = noMaterials();
  for (const box of sources.querySelectorAll('input')) box.checked = false;
  files.clear();
  taskChoice.replaceChildren();
  summarizeExtras();
}
// サーバーが未送信で拒否したときに選択を戻す。本文は再確認で取り直すまで送信できない。
function restoreExtras({ sourceIds, targetPaths }) {
  for (const box of sources.querySelectorAll('input')) box.checked = sourceIds.includes(box.value);
  files.restore(targetPaths);
  if (sourceIds.length + targetPaths.length) materials = undefined;
  summarizeExtras();
}
clear.onclick = () => {
  clearComparison();
  invalidate();
  resetExtras();
  extras.open = true;
  requirements();
};
async function inspect() {
  const id = ++inspection;
  const version = generation;
  const input = attachments();
  const n = input.sourceIds.length + input.targetPaths.length;
  summarizeExtras('確認中 · ');
  materials = n ? undefined : '';
  detail.textContent = n ? '本文を取得中…' : noMaterials();
  requirements();
  if (!n) return;
  try {
    const result = await post(consultEndpoint, { ...input, action: 'inspect' });
    if (
      id !== inspection ||
      !(await verify(version, input.projectId)) ||
      id !== inspection ||
      version !== generation
    )
      return;
    if (typeof result.materials !== 'string' || !result.materials) throw new Error();
    showMaterials(result.materials, input);
  } catch {
    if (id !== inspection || version !== generation) return;
    rejectMaterials();
  }
  requirements();
}
function showMaterials(text, input) {
  detail.textContent = materials = text;
  summarizeExtras();
  if (input.sourceIds.length === 1 && !input.targetPaths.length && input.sourceIds[0] === active.taskId) {
    const prefix = 'タスク　' + active.title + '\n';
    if (materials.startsWith(prefix)) {
      const description = materials.slice(prefix.length).trim();
      if (description)
        included.textContent +=
          ' — ' + description.slice(0, 80) + (description.length > 80 ? '…' : '');
    }
  }
}
function rejectMaterials() {
  materials = undefined;
  summarizeExtras('確認失敗 · ');
  detail.textContent =
    '本文を取得できません。機密情報、容量、変更の有無を確認し、選び直してください。';
}
// 本文だけの変更は一覧に現れないため、復帰時に取り直す。変更がなければ表示に触れない。
async function reinspect(id, redraw) {
  const input = attachments();
  if (!(input.sourceIds.length + input.targetPaths.length)) {
    if (redraw) {
      inspection++;
      materials = '';
      detail.textContent = noMaterials();
      summarizeExtras();
    }
    return;
  }
  const current = inspection;
  const live = () => id === recheckId && current === inspection;
  try {
    const result = await post(consultEndpoint, { ...input, action: 'inspect' });
    if (!live()) return;
    if (typeof result.materials !== 'string' || !result.materials) throw new Error();
    // 復帰前に始めた取得の古い本文で上書きさせない。
    inspection++;
    if (redraw || result.materials !== materials) showMaterials(result.materials, input);
  } catch (error) {
    if (!live()) return;
    // 通信の失敗は再確認の失敗として扱い、更新ボタンでやり直せるようにする。
    if (!error.status) throw error;
    inspection++;
    rejectMaterials();
  }
}
sources.oninput = (event) => {
  const removed = event.target.closest('[data-kind="タスク"]') && !event.target.checked;
  inspect();
  // 解除したタスクの行は消えるため、候補欄（候補がなければ見出し）へフォーカスを移す。
  if (!removed) return;
  (taskPicker.hidden
    ? sources.querySelector('[data-kind="タスク"] > summary')
    : taskChoice
  ).focus();
};

function picker() {
  const container = node('div', '');
  const label = node('label', '追跡ファイルを検索');
  const search = Object.assign(document.createElement('input'), {
    type: 'search',
    id: 'files',
    placeholder: 'ファイル名または相対パス',
  });
  label.append(search);
  $('files').parentElement.replaceWith(container);
  const tree = node('div', '');
  tree.id = 'tracked';
  const summary = node('div', '');
  summary.id = 'selected-files';
  summary.setAttribute('aria-live', 'polite');
  container.append(label, tree, summary);
  let paths = [];
  let unavailable = false;
  let attachments = new Set();
  let targets = new Set();
  let cleared = false;
  let lost = false;
  const selected = () => (view === 'impact' ? targets : attachments);
  function render() {
    const set = selected();
    const filter = search.value.toLowerCase();
    const open = new Set([...tree.querySelectorAll('details[open]')].map((d) => d.dataset.path));
    tree.replaceChildren();
    const folders = new Map();
    for (const path of paths) {
      if (!path.toLowerCase().includes(filter)) continue;
      let parent = tree;
      let prefix = '';
      for (const part of path.split('/').slice(0, -1)) {
        prefix += part + '/';
        if (!folders.has(prefix)) {
          const details = node('details', '');
          details.className = 'fold';
          details.dataset.path = prefix;
          details.open = !!filter || open.has(prefix);
          details.append(node('summary', part + '/'));
          parent.append(details);
          folders.set(prefix, details);
        }
        parent = folders.get(prefix);
      }
      const row = node('label', '');
      const box = Object.assign(document.createElement('input'), {
        type: 'checkbox',
        value: path,
        checked: set.has(path),
        disabled: set.size >= 25 && !set.has(path),
      });
      box.oninput = (event) => {
        event.stopPropagation();
        if (box.checked) set.add(path);
        else set.delete(path);
        changed();
        tree.querySelectorAll('input').forEach((input) => {
          input.disabled = set.size >= 25 && !input.checked;
        });
      };
      row.append(box, ' ' + path);
      parent.append(row);
    }
    if (!tree.childElementCount)
      tree.textContent = unavailable
        ? '一覧を取得できません。履歴・設定を更新してください。'
        : '該当する追跡ファイルはありません。';
    for (const fold of [fileFold, impactFold])
      fold.note.textContent = unavailable ? '一覧を取得できません' : '';
    extrasNote.textContent = unavailable ? '追跡ファイルの一覧を取得できません' : '';
    summarize();
  }
  function summarize() {
    const set = selected();
    fileFold.count.textContent = attachments.size + '件を選択中';
    fileFold.count.classList.toggle('included', attachments.size > 0);
    impactFold.count.textContent = targets.size + ' / 25件を選択';
    summary.replaceChildren(
      node('strong', (set === attachments ? 'ファイルの選択 ' : '選択 ') + set.size + ' / 25 件'),
    );
    for (const path of set) {
      const row = node('div', path + ' ');
      const remove = node('button', '解除');
      remove.setAttribute('aria-label', '解除 ' + path);
      remove.onclick = () => {
        set.delete(path);
        changed();
        render();
      };
      row.append(remove);
      summary.append(row);
    }
    $('analyze').disabled = !set.size;
  }
  function changed() {
    summarize();
    clearComparison();
    invalidate();
    if (selected() === attachments) inspect();
    if (selected() === targets) {
      cleared = !targets.size;
      lost = false;
      for (const box of $('targets').querySelectorAll('input'))
        if (!targets.has(box.value)) box.checked = false;
    }
    requirements();
  }
  search.oninput = (event) => {
    event.stopPropagation();
    render();
  };
  return {
    attachments: () => [...attachments],
    restore(selected) {
      attachments = new Set(selected.filter((path) => paths.includes(path)));
      render();
    },
    clear() {
      attachments.clear();
      if (view !== 'impact') search.value = '';
      render();
    },
    reset() {
      paths = [];
      attachments.clear();
      targets.clear();
      cleared = lost = false;
      tree.replaceChildren();
      search.value = '';
    },
    configure(data, same) {
      unavailable = !data?.paths;
      paths = data?.paths ?? [];
      attachments = new Set(
        disabledTools.includes('get_files')
          ? []
          : [...attachments].filter((path) => paths.includes(path)),
      );
      const previous = same ? targets : new Set(analyzed);
      targets = new Set([...previous].filter((path) => paths.includes(path)));
      if (previous.size) lost = !targets.size;
      render();
    },
    show() {
      if (impactPanel) {
        if (view === 'impact') {
          impactFold.element.append(container);
          impactPanel.prepend(impactFold.element);
        } else fileSection.append(container);
      }
      label.firstChild.textContent =
        selected() === attachments
          ? consulting
            ? '相談に添付するファイル（任意）'
            : '参考に添付するファイル（任意。変更は許可しません）'
          : '分析する追跡ファイル（最大25件。未選択ならすべてのファイルが対象）';
      render();
    },
    paths: () => [...selected()],
    // 一覧の取得失敗や分析済みファイルの消失を「未選択」とみなして範囲を広げない。
    whole: () => !unavailable && !targets.size && (cleared || (!lost && !analyzed.length)),
    unavailable: () => unavailable,
    useWhole() {
      targets.clear();
      cleared = true;
      for (const box of $('targets').querySelectorAll('input')) box.checked = false;
      render();
    },
    matches: () => analyzed.length === targets.size && analyzed.every((path) => targets.has(path)),
  };
}
const files = picker();

function showMode() {
  $('draft').querySelector(':scope > small').textContent = consulting
    ? '送信先・権限・機密・利用料金を確認してください。Enter で改行します。'
    : 'Enter で改行 · Ctrl / ⌘ + Enter で確認。シェル実行はしません。秘密情報を入力しないでください。';
  $('scope').parentElement.hidden = consulting && view !== 'impact';
  ask.setAttribute('aria-pressed', String(consulting));
  implement.setAttribute('aria-pressed', String(!consulting));
  implementation.hidden = consulting;
  $('approval').hidden = consulting;
  $('follow').hidden = consulting || !followId;
  $('mode').textContent = consulting
    ? '質問・相談（読み取り専用）'
    : followId
      ? '追加指示　' + followId
      : '新しい依頼';
  $('preview').textContent = consulting ? '質問を送信' : '送信内容を確認';
  $('request').placeholder = consulting
    ? 'いま設定されているタスク読めている？'
    : '例　保存前に空欄を検査してください';
  $('scope').previousElementSibling.textContent =
    consulting && view !== 'impact' ? '参照範囲' : '対象と規約';
  progress.textContent = consulting
    ? '質問と選択した内容だけを送信します。回答から変更は行いません。'
    : '影響分析 → 仕様・観点表との意味照合 → 候補選択 → 差分と理由の確認 → 承認';
  if (!impactPanel) {
    $('analyze').hidden = consulting;
    $('analyze').previousElementSibling.hidden = consulting;
  }
  files.show();
  showScope();
}
function showScope() {
  const whole = files.whole();
  $('target-scope').textContent = whole
    ? '影響範囲は未選択です。すべてのファイルが対象です。機密ファイル・Git 管理外・除外対象は含みません。送信内容の確認で対象の版を記録し直した場合、以前の提案は承認できなくなります。'
    : files.unavailable()
      ? '追跡ファイルの一覧を取得できないため、対象を確定できません。'
      : '影響範囲で選んだファイルに限定します。送信と変更を許可するものを選んでください。';
  $('targets').hidden = $('targets-fold').hidden = whole;
  $('all-files').hidden = whole || files.unavailable();
}
$('all-files').onclick = () => {
  clearComparison();
  invalidate();
  files.useWhole();
  requirements();
};
function switchMode(value) {
  if (consulting === value || !active || $('workspace').hidden) return;
  consulting = value;
  renderSources(sourceItems, sourceTask, true);
  resetExtras();
  $('allow-new').checked = false;
  for (const box of $('targets').querySelectorAll('input')) box.checked = false;
  lastFailure = undefined;
  transcript = transcript.filter((turn) => turn.answer);
  generation++;
  invalidate();
  clearComparison();
  resetApproval();
  showMode();
  $('history').replaceChildren();
  renderHistory(historyData, selectedId);
  busy(sending.has(deliveryKey()));
  notice(
    consulting
      ? '相談の回答は読み取り専用です。'
      : '実装依頼に切り替えました。対象と規約を確認してください。',
  );
}
ask.onclick = () => switchMode(true);
implement.onclick = () => switchMode(false);
document.addEventListener('ach:screen', ({ detail }) => {
  if (detail === view) return;
  view = detail;
  invalidate();
  showMode();
  if (active) requirements();
});

for (const a of $('links').querySelectorAll('a')) {
  a.href += location.hash;
  a.target = '_blank';
  a.rel = 'noopener';
}

function api(path, { method = 'GET', body, signal } = {}) {
  if (!path.startsWith('/api/') || new URL(path, location.origin).origin !== location.origin)
    throw new Error();
  return request(path, {
    method,
    signal,
    cache: 'no-store',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
const post = (path, body) => api(path, { method: 'POST', body });
function resetApproval() {
  selection++;
  dispose?.();
  dispose = undefined;
  $('approval').replaceChildren();
}
function invalidate() {
  outgoing = undefined;
  doubtful = false;
  doubts.hidden = true;
  doubts.replaceChildren();
  $('confirmation').hidden = true;
  $('send').disabled = true;
  $('payload').textContent = $('destination').textContent = '';
  $('references').textContent = '';
  $('coverage').replaceChildren();
}
function clearComparison() {
  $('comparison').hidden = true;
  $('comparison').replaceChildren();
}
function clearFollow() {
  clearComparison();
  followId = undefined;
  $('context').value = '';
  $('follow').hidden = true;
  $('mode').textContent = '新しい依頼';
  invalidate();
}
// 表示と入力、送信前の確認を残し、案件を照合できるまで送信と通信結果の反映だけを止める。
function pause() {
  recheckId++;
  if (!hold) {
    let done;
    const promise = new Promise((resolve) => (done = resolve));
    hold = { promise, done };
  }
  requirements();
}
function release() {
  recheckId++;
  interrupted = false;
  hold?.done();
  hold = undefined;
}
function stop() {
  generation++;
  release();
  clearComparison();
  resetApproval();
  invalidate();
  $('workspace').hidden = true;
  $('preview').disabled = true;
  $('task').disabled = true;
  $('history').replaceChildren();
  $('project').textContent = $('connection').textContent = '';
  $('task-state').replaceChildren();
  notice('作業対象を確認中…');
}
function resetDraft() {
  active = selectedId = seen = undefined;
  manual = false;
  clearFollow();
  files.reset();
  sources.replaceChildren();
  resetExtras();
  transcript = [];
  lastFailure = undefined;
  historyData = undefined;
  for (const id of ['files', 'request']) $(id).value = '';
  $('limit').value = '100';
  $('allow-new').checked = false;
  $('targets').replaceChildren();
  $('template').replaceChildren();
  $('rules').replaceChildren();
}
function busy(value) {
  for (const id of ['ai', 'draft', 'scope', 'send', 'preview']) $(id).disabled = value;
  if (!value) requirements();
}
function summarizeChoices() {
  for (const id of ['targets', 'rules'])
    $(id + '-count').textContent =
      checked(id).length + ' / ' + $(id).querySelectorAll('input').length + '件を選択';
}
function requirements() {
  summarizeChoices();
  $('send').disabled = !outgoing || doubtful || $('draft').disabled || !!hold;
  const codex = $('ai').value === 'Codex';
  const connected = codex ? settings?.state === 'ready' : settings?.claudeConfigured;
  $('connect').href = '/ai-settings?view=' + (codex ? 'codex' : 'claude') + '&from=chat' + location.hash;
  $('connect').textContent = connected ? 'AI接続設定' : $('ai').value + ' を接続（別タブ）';
  $('connection').textContent = connected
    ? codex
      ? 'ログイン済み'
      : settings.claudeVerified ? '認証済み（前回送信時）' : 'キー設定済み・認証未確認'
    : codex
      ? 'AI接続設定で Codex にログインしてください'
      : settings?.claudeRejected ? '認証失敗・Claude を再設定してください' : 'AI接続設定で Claude のキーを設定してください';
  const missing = [];
  if (materials === undefined) missing.push('添付内容の確認');
  if (!connected) missing.push('AI接続設定');
  if (!$('request').value.trim()) missing.push(consulting ? '質問を入力' : '依頼文を入力');
  showScope();
  const whole = files.whole();
  guide.hidden = consulting || whole || (active?.analysisId && files.matches() && analyzed.length);
  if (!consulting) {
    const off = disabledTools.filter(
      (n) =>
        !optionalTools.includes(n) &&
        !['generate_test_cases', 'generate_uml', 'propose_conflict_fix', 'get_history', 'search_design', 'compare_design', 'run_tests'].includes(n),
    );
    if (off.length) missing.push('Tool設定で有効にしてください　' + off.join('、'));
    if (files.unavailable()) missing.push('追跡ファイル一覧の取得（履歴・設定を更新）');
    else if (!guide.hidden) missing.push('影響分析で追跡ファイルを選んで分析を保存');
    else if (!whole && !checked('targets').length) missing.push('送信ファイルの選択');
    if (!$('template').value) missing.push('規約・雛形で雛形を登録して選択');
    if (!checked('rules').length) missing.push('規約を選択');
    if (followId && !$('context').value.trim()) missing.push('前案の文脈');
    if (!$('limit').value || !$('limit').validity.valid) missing.push('行数の上限');
  }
  $('missing').textContent = missing.length ? '必要な項目　' + missing.join('・') : '';
  $('preview').disabled = !!missing.length || $('draft').disabled || !!hold;
  return !missing.length && !hold;
}
function choices(id, items, values) {
  $(id).replaceChildren(
    ...items.map(({ id, title }) => {
      const label = node('label', '');
      label.append(
        Object.assign(document.createElement('input'), {
          type: 'checkbox',
          value: id,
          checked: values.includes(id),
        }),
        ' ' + title,
      );
      return label;
    }),
  );
}
const wholeText = (id) => id + ' · すべてのファイルを対象に記録済み';
function configure(data, task, impact, same, tracked, revision) {
  disabledTools = data.disabledTools ?? [];
  optionalTools = data.optionalTools ?? ['analyze_spec_change', 'check_traceability', 'check_phase_gate', 'suggest_next_task'];
  const unavailable = disabledTools.filter((n) =>
    optionalTools.includes(n) || ['get_task', 'search_spec', 'search_design', 'get_rules', 'get_files'].includes(n),
  );
  sourceNotice.textContent = unavailable.length
    ? 'Tool設定でオフ　' + unavailable.join('、') + '。質問だけでも送信できます。'
    : '';
  if (disabledTools.includes('get_history')) clearFollow();
  renderSources(tracked?.choices ?? [], task, same);
  fileSection.hidden = disabledTools.includes('get_files');
  const rules = same && manual ? checked('rules') : (task.ruleIds ?? []);
  choices('rules', data.rules, rules);
  $('source').textContent = manual
    ? '手動'
    : ({ project: '案件設定', task: 'タスク設定' }[task.ruleSource] ?? '手動で選択');
  const previous = $('template').value;
  $('template').replaceChildren(...data.templates.map((t) => new Option(t.title, t.id)));
  if (previous) $('template').value = previous;
  analyzed = data.targets[task.id] ?? [];
  files.configure(tracked, same);
  const unchanged = same && active.analysisId === impact?.id;
  showMode();
  choices(
    'targets',
    analyzed.filter((id) => tracked?.paths?.includes(id)).map((id) => ({ id, title: id })),
    unchanged ? checked('targets') : [],
  );
  if (impact?.scope === 'all') $('impact').textContent = wholeText(impact.id);
  else
    $('impact').textContent = impact
      ? [
          impact.id,
          'リスク ' + (impact.risk ?? '未評価'),
          ...(impact.reasons ?? []),
          ...(impact.features ?? []),
          ...(impact.tests ?? []),
        ].join(' · ')
      : '未分析';
  active = {
    ...scope(),
    title: task.title,
    revision,
    analysisId: impact?.id,
    toolRevision: tracked?.toolRevision,
  };
}

async function approval(row) {
  resetApproval();
  selectedId = row.resultId;
  const revision = selection;
  const container = node('div', '承認機能を読み込み中…');
  $('approval').replaceChildren(container);
  try {
    const { mountChatApproval } = await import('/shared/chat-approval.js');
    if (revision !== selection) return;
    container.replaceChildren();
    dispose = mountChatApproval(container, {
      ...scope(),
      instructionId: row.instructionId,
      resultId: row.resultId,
      analysisId: row.analysisId,
      api,
      onChange: async ({ resultId }) => {
        if (hold) await hold.promise;
        if (revision === selection && resultId === row.resultId) refresh(resultId);
      },
    });
  } catch {
    if (revision === selection)
      container.textContent =
        '承認機能が未導入、または読み込めないため承認できません。履歴と追加指示は利用できます。';
  }
}
function longText(title, text) {
  const details = node('details', '');
  details.className = 'fold';
  details.append(node('summary', title), node('pre', text));
  return details;
}
function renderHistory(history, wanted) {
  historyData = history;
  const list = $('history');
  const rows = new Map();
  for (const item of history.instructions) {
    if (item.taskId !== active.taskId) continue;
    const row = history.results.find((r) => r.instructionId === item.id);
    const entry = node('article', '');
    entry.append(
      node('strong', 'YOU > ' + item.createdAt),
      item.instruction.length > 4000
        ? historyFold(
            longText('送信した指示（' + item.instruction.length + ' 文字）', item.instruction),
            item.id + ' instruction',
          )
        : node('p', item.instruction),
      node('small', item.id),
    );
    entry.append(node('p', item.ai + ' > ' + (row ? outcome(row) : '手渡し')));
    if (['failed', 'invalid', 'unknown', 'pending'].includes(row?.status))
      entry.dataset.attention = 'true';
    if (row) {
      if (row.status === 'invalid' && row.resultId === lastFailure?.resultId && !consulting)
        unverified(entry, lastFailure.unverified);
      entry.append(
        node(
          'small',
          [
            row.resultId,
            row.analysisId,
            row.model,
            ...(row.targetPaths.length || !row.targetCount
              ? row.targetPaths.map((path) => (row.newPaths?.includes(path) ? '新規 ' : '') + path)
              : ['すべてのファイル ' + row.targetCount + ' 件']),
            ...row.changeIds,
          ].join(' · '),
        ),
      );
      if (row.materials) entry.append(node('p', '添付した資料　' + row.materials.join('、')));
      if (row.checks) {
        const log = node('details', '');
        const failed = row.checks.some((r) => r.status !== 'passed') || row.stale;
        if (failed) entry.dataset.attention = 'true';
        log.append(
          node(
            'summary',
            '実装チェック · ' +
              (row.stale
                ? '再照合が必要です'
                : failed
                  ? '停止'
                  : row.decision
                    ? '生成前の確認済み'
                    : '必須項目に合格'),
          ),
        );
        for (const result of row.checks) {
          const info = node('details', '');
          info.append(
            node(
              'summary',
              result.name +
                ' · ' +
                (result.status === 'passed'
                  ? '合格'
                  : result.status === 'skipped'
                    ? '未実施'
                    : '要修正'),
            ),
          );
          for (const line of result.details) info.append(node('p', line));
          log.append(
            historyFold(info, [item.id, 'check', result.name].join(' '), result.status !== 'passed'),
          );
        }
        if (row.comparisonId && !row.checks.some((r) => r.name === 'run_tests'))
          log.append(node('p', 'run_tests · 未実施（許可定義なし）'));
        if (row.comparisonId && !row.checks.some((r) => r.name === 'compare_design'))
          log.append(node('p', '設計照合 · 関連設計なし'));
        if (failed)
          log.append(node('p', 'Tool設定・根拠と依頼文を確認し、修正後に再照合してください。'));
        entry.append(historyFold(log, item.id + ' checks', Boolean(failed)));
      }
      if (row.decision) {
        const log = node('details', '');
        const report = node('div', '');
        showComparison(
          {
            comparisonId: row.resultId,
            comparison: row.decision,
            references: row.references,
            newPaths: row.candidateNewPaths,
          },
          report,
        );
        log.append(node('summary', '照合記録 · ' + verdicts[row.decision.status]), report);
        entry.append(historyFold(log, item.id + ' decision'));
      }
      if (row.status === 'success') {
        if (row.comparisonId)
          entry.append(node('p', '採用案　' + row.candidateId + ' · ' + row.comparisonId));
        if (row.checksPassed !== false || row.changeIds.length) rows.set(row.resultId, row);
        const details = node('details', '');
        const answer = JSON.parse(row.text);
        details.append(
          node('summary', '未検証の差分と変更理由'),
          node('pre', answer.patch),
          node('ol', ''),
        );
        for (const block of answer.blocks) details.lastChild.append(node('li', block.reason));
        const select = node('button', 'この結果の承認へ');
        select.onclick = () => {
          if (!entry.isConnected) return;
          approval(row);
          document.dispatchEvent(new CustomEvent('ach:workflow', { detail: 'approve' }));
          $('approval').scrollIntoView();
        };
        const follow = node('button', 'この案に追加指示');
        follow.onclick = () => {
          if (!entry.isConnected || $('draft').disabled) return;
          clearComparison();
          invalidate();
          followId = row.resultId;
          $('mode').textContent = '追加指示　' + followId;
          const tests = row.checks?.find(
            (r) => r.name === 'run_tests' && r.details.some((s) => s.startsWith('Docker ')),
          );
          $('context').value = [
            ...answer.blocks.map((b) => b.reason),
            ...(tests && !row.stale ? ['run_tests ' + tests.status, ...tests.details] : []),
          ].join('\n');
          $('follow').hidden = false;
          requirements();
          document.dispatchEvent(new CustomEvent('ach:workflow', { detail: 'request' }));
          $('request').focus();
        };
        entry.append(historyFold(details, item.id + ' answer', row.resultId === wanted));
        if (!consulting) {
          select.disabled = row.checksPassed === false;
          follow.disabled = disabledTools.includes('get_history');
          entry.append(select, ' ', follow);
        }
      }
    }
    list.append(entry);
  }
  for (const turn of transcript) {
    const entry = node('article', '');
    entry.append(
      node('strong', '質問・相談 · 読み取り専用'),
      node('p', turn.request),
      node('small', turn.ai),
      node('p', turn.answer ?? outcome(turn)),
    );
    unverified(entry, turn.unverified);
    list.append(entry);
  }
  if (!list.children.length) list.append('> このタスクの履歴はありません。');
  if (history.hiddenCount)
    list.append(node('p', history.hiddenCount + ' 件の指示を安全のため非表示にしました。'));
  if (followId && !history.results.some((r) => r.resultId === followId && r.status === 'success'))
    clearFollow();
  summarizeHistory();
  list.scrollTop = list.scrollHeight;
  unscrolled = !$('history-fold').open;
  const row =
    rows.get(wanted) ??
    (history.results.some((r) => r.resultId === wanted && r.checksPassed === false)
      ? null
      : [...rows.values()].at(-1));
  if (row && !consulting) {
    if (row.resultId === wanted)
      progress.textContent = '差分と理由を確認してください。承認した変更だけが反映されます。';
    approval(row);
  }
}

async function verify(version, projectId, revision = active?.revision, status = '') {
  let data;
  // 照合の通信中に画面へ復帰すると案件 ID が一時的に空になる。再確認を待って照合し直す。
  do {
    if (hold) await hold.promise;
    if (version !== generation) return false;
    data = await api('/api/implementation');
    if (version !== generation) return false;
  } while (hold);
  if (
    data.projectId !== projectId ||
    data.selectionRevision !== revision ||
    nav.dataset.activeProjectId !== projectId ||
    nav.dataset.projectState !== 'ready'
  ) {
    stop();
    resetDraft();
    notice(status + '案件が変わりました。ページを再読込してください。');
    return false;
  }
  return true;
}

const taskRows = (data, impl) =>
  data.tasks.filter((t) => impl.tasks.some((i) => i.id === t.id));
// 完了したタスクは一覧に出さない。選択中のタスクが完了した場合だけは残し、別のタスクに替えない。
function listTasks(data, impl, selected) {
  taskStates = new Map(
    impl.tasks
      .filter((task) => task.status || task.checkpoint)
      .map((task) => [task.id, stateOf(task)]),
  );
  $('task').replaceChildren(
    ...taskRows(data, impl)
      .filter((t) => t.id === selected || !finished(t.id))
      .map((t) => {
        const option = new Option(
          t.title + ' · ' + t.id + (finished(t.id) ? '（完了）' : ''),
          t.id,
        );
        const plan = impl.tasks.find((item) => item.id === t.id)?.planId;
        if (plan) option.dataset.planId = plan;
        return option;
      }),
  );
  $('project').textContent = data.name;
  const state = taskStates.get(selected);
  $('task-state').replaceChildren(...(state ? [statusBadge(state)] : []));
  if (finished(selected))
    $('task-state').append(
      node('span', 'このタスクは完了しています。選択はそのままです。別のタスクは一覧から選べます。'),
    );
}
// 一覧だけが一時的に取得できない場合、選択を外さず再試行を待つ。
const readListing = () =>
  api(endpoint + '?tracked').catch((error) => {
    if (active && shown.listed) throw error;
    return null;
  });
// 指示・結果・変更案は照合や送信そのもので増える。条件の変更とは分け、履歴の更新として扱う。
// 全ファイルの送信確認は影響分析も記録するため、現在のタスクの分析は版だけを別に比べる。
const impactVersion = (impact, targets = []) => JSON.stringify([impact?.id ?? null, targets]);
const signatures = (data, impl, listing, history, taskId) => {
  const { instructions, aiResults, changes, ...conditions } = impl;
  const { [taskId]: impact, ...impacts } = impl.impacts;
  const { [taskId]: targets, ...otherTargets } = data.targets;
  return {
    listed: !!listing,
    impact: impactVersion(impact, targets),
    config: JSON.stringify([
      { ...data, targets: otherTargets },
      { ...conditions, impacts },
      listing,
    ]),
    history: JSON.stringify([history, instructions, aiResults, changes]),
  };
};

// 確認を表示した後に内容が変わったら、同意も含めて取り消す。
function withdraw() {
  if (!outgoing && doubts.hidden) return;
  invalidate();
  notice(
    '未送信です。送信前の確認を表示した後に、資料・設定・接続のいずれかが変わりました。入力は残しています。表示を確認し、「' +
      $('preview').textContent +
      '」をもう一度押してください。',
  );
}
// 画面復帰時の照合。同じ案件・タスク・選択世代なら、変わった部分だけをその場で更新する。
async function recheck() {
  pause();
  const id = recheckId;
  const { projectId, taskId, revision } = active;
  const query = new URLSearchParams(location.search);
  if (
    (query.get('projectId') ?? projectId) !== projectId ||
    (query.get('taskId') ?? taskId) !== taskId
  ) {
    refresh();
    return;
  }
  try {
    const [data, impl, connection, history, listing] = await Promise.all([
      api('/api/ai-rules'),
      api('/api/implementation'),
      api('/api/ai-settings'),
      api(endpoint + '?taskId=' + encodeURIComponent(taskId)),
      readListing(),
    ]);
    if (id !== recheckId) return;
    const task = taskRows(data, impl).find((t) => t.id === taskId);
    if (
      [data, impl, history].some((item) => item.projectId !== projectId) ||
      impl.selectionRevision !== revision ||
      !task
    ) {
      refresh();
      return;
    }
    const before = displayed();
    const text = materials;
    settings = connection;
    const next = signatures(data, impl, listing, history, taskId);
    const revised = next.config !== shown.config || next.impact !== shown.impact;
    let withdrawn = revised || displayed() !== before;
    if (revised) {
      clearComparison();
      listTasks(data, impl, taskId);
      $('task').value = taskId;
      const tracked =
        listing?.projectId === projectId && listing.selectionRevision === revision ? listing : null;
      configure(data, task, impl.impacts[taskId], true, tracked, revision);
    }
    await reinspect(id, revised);
    if (id !== recheckId) return;
    withdrawn ||= materials !== text;
    // 承認欄は分析・資料の版にも依存するため、どちらが変わっても組み立て直す。
    if (revised || next.history !== shown.history) {
      const list = $('history');
      const top = list.scrollTop;
      const latest = top + list.clientHeight >= list.scrollHeight - 1;
      list.replaceChildren();
      renderHistory(history, selectedId);
      if (!latest) list.scrollTop = top;
    }
    shown = next;
    if (interrupted)
      notice(
        sending.has(deliveryKey())
          ? '送信中です。再送しないでください。'
          : '案件を再確認しました。',
      );
    if (withdrawn) withdraw();
    showConflicts();
    release();
    requirements();
  } catch {
    if (id !== recheckId) return;
    interrupted = true;
    notice('履歴・設定を取得できません。入力は保持しています。更新してください。');
  }
}
function projectChanged() {
  const { projectState, activeProjectId } = nav.dataset;
  if (active && !$('workspace').hidden) {
    if (projectState === 'loading') {
      pause();
      return;
    }
    if (projectState === 'error') {
      pause();
      interrupted = true;
      // 承認欄は確認できない間に閉じるため、復旧時に履歴から組み立て直す。
      shown.history = undefined;
      notice('案件を確認できるまで送信を停止します。入力は保持しています。更新してください。');
      return;
    }
    if (projectState === 'ready' && activeProjectId === active.projectId) {
      recheck();
      return;
    }
  }
  refresh();
}

// 共通ナビは、タスクを選び終えるまで移動を待つ。
function refresh(...args) {
  return (nav.selectionReady = reload(...args));
}
async function reload(wanted = selectedId, message = '', caution = '') {
  stop();
  const version = generation;
  const { projectId } = scope();
  if (nav.dataset.projectState !== 'ready' || !projectId) {
    // 一時的な取得失敗では下書きを捨てず、復旧後に案件と世代を照合する。
    if (!['loading', 'error'].includes(nav.dataset.projectState)) resetDraft();
    notice(
      nav.dataset.projectState === 'ready'
        ? '案件管理で案件を選んでください。'
        : '案件を確認できるまで操作を停止します。',
    );
    return;
  }
  if (active && active.projectId !== projectId) {
    resetDraft();
    $('task').replaceChildren();
  }
  try {
    const [data, impl, connection] = await Promise.all([
      api('/api/ai-rules'),
      api('/api/implementation'),
      api('/api/ai-settings'),
    ]);
    if (version !== generation) return;
    if (data.projectId !== projectId || impl.projectId !== projectId) throw new Error();
    const tasks = taskRows(data, impl);
    const query = new URLSearchParams(location.search);
    const requested = query.getAll('taskId');
    if (
      ['projectId', 'planId', 'taskId'].some((key) => query.getAll(key).length > 1) ||
      (query.has('projectId') && query.get('projectId') !== projectId) ||
      (query.has('planId') &&
        !impl.tasks.some((t) => t.id === requested[0] && t.planId === query.get('planId')))
    ) {
      resetDraft();
      $('task').replaceChildren();
      notice('リンク先の案件と一致しません。タスク管理で対象を確認してください。');
      return;
    }
    const wantedTask = requested[0] ?? $('task').value;
    const task =
      requested.length || wantedTask
        ? tasks.find((t) => t.id && t.id === wantedTask)
        : tasks.find((t) => impl.tasks.find((item) => item.id === t.id).status !== 'done');
    const same =
      active?.projectId === projectId &&
      active.taskId === task?.id &&
      active.revision === impl.selectionRevision;
    if (!same) resetDraft();
    listTasks(data, impl, task?.id);
    if (!task) {
      if (tasks.length && !wantedTask) {
        notice(
          '完了していないタスクはありません。タスク管理で新しく作成するか、「完了」タブのタスクを選んで実装チャットを開いてください。',
        );
      } else if (tasks.length) {
        $('task').selectedIndex = -1;
        $('task').disabled = false;
        notice('指定したタスクが見つかりません。対象を選び直してください。');
      } else notice('タスク管理でタスクを作成してください。');
      return;
    }
    $('task').value = task.id;

    $('task').disabled = false;
    const [history, listing] = await Promise.all([
      api(endpoint + '?taskId=' + encodeURIComponent(task.id)),
      readListing(),
    ]);
    if (!(await verify(version, projectId, impl.selectionRevision)) || generation !== version)
      return;
    if (history.projectId !== projectId) throw new Error();
    settings = connection;
    const tracked =
      listing?.projectId === projectId && listing.selectionRevision === impl.selectionRevision
        ? listing
        : null;
    configure(data, task, impl.impacts[task.id], same, tracked, impl.selectionRevision);
    inspect();
    $('workspace').hidden = false;
    renderHistory(history, same ? wanted : undefined);
    const conflicts = showConflicts();
    shown = signatures(data, impl, listing, history, task.id);
    const pending = sending.has(deliveryKey());
    busy(pending);
    if (pending) notice('送信中です。再送しないでください。');
    else if (caution) showUnsettled(message + '\n\n' + caution);
    else notice(message || '履歴を確認しました。');
    continueRecheck(conflicts);
  } catch {
    if (version === generation)
      notice('履歴・設定を取得できません。起動URLと案件を確認し、更新してください。');
  }
}

const verdicts = {
  clear: '矛盾なし',
  conflict: '矛盾',
  ambiguous: '曖昧',
  insufficient: '根拠不足',
};
function referenceText(references) {
  return references
    .map((r) => [r.ref, r.location, r.sourceId, r.itemId, r.id].filter(Boolean).join(' · '))
    .join('\n');
}
// 矛盾の詳細と直し方は、影響分析とチャットの両方の画面に同じ部品で示す。
let conflictPanel;
async function showConflicts() {
  const target = scope();
  if (!target.projectId || !target.taskId) return false;
  try {
    conflictPanel ??= import('/static/shared/conflicts.js').then(({ mountConflicts }) =>
      mountConflicts($('conflicts'), { onRecheck: recheckConflicts }),
    );
    return await (await conflictPanel).load(target);
  } catch {
    conflictPanel = undefined;
    return false;
  }
}
// 「差分確認・承認」から再照合へ進んだときは、読込の後に1回だけ送信の確認を開く。
async function continueRecheck(ready) {
  const url = new URL(location.href);
  if (url.searchParams.get('recheck') !== '1') return;
  url.searchParams.delete('recheck');
  window.history.replaceState(null, '', url);
  const value = (await ready) && (await conflictPanel)?.recheck();
  if (value) await recheckConflicts(value);
}
// 前回と同じ条件で、直した依頼文の送信確認を開く。送信は利用者が承認したときだけ行う。
async function recheckConflicts({ request, conditions }) {
  if (!active || hold || $('draft').disabled || $('workspace').hidden) {
    notice('案件の確認または処理の完了後に、もう一度操作してください。');
    return;
  }
  const typed = $('request').value;
  if (
    typed.trim() &&
    typed !== request &&
    !window.confirm('入力中の依頼文を、矛盾を直した依頼文に置き換えますか？')
  )
    return;
  // 送信の確認はチャットの画面にある。影響分析から始めたときも切り替えて続ける。
  if (view === 'impact') document.dispatchEvent(new CustomEvent('ach:workflow', { detail: 'chat' }));
  switchMode(false);
  clearComparison();
  invalidate();
  followId = undefined;
  $('follow').hidden = true;
  manual = true;
  $('source').textContent = '手動';
  const check = (id, values) => {
    for (const box of $(id).querySelectorAll('input')) box.checked = values.includes(box.value);
  };
  check('rules', conditions.ruleIds);
  if (conditions.templateId) $('template').value = conditions.templateId;
  if (conditions.whole) files.useWhole();
  else check('targets', conditions.targetPaths);
  $('allow-new').checked = conditions.allowNewFiles;
  $('request').value = request ?? '';
  restoreExtras({ sourceIds: conditions.sourceIds, targetPaths: conditions.attachedPaths });
  await inspect();
  if (!requirements()) {
    notice('直した依頼文を入れました。足りない項目を補ってから「送信内容を確認」を押してください。');
    $('request').focus();
    return;
  }
  run('preview');
}
function showComparison(
  { comparisonId, comparison, references, newPaths = [] },
  panel = $('comparison'),
) {
  const isNew = (path) => newPaths.includes(path);
  const live = panel === $('comparison');
  const cards = node('div', '');
  cards.className = 'cards';
  panel.replaceChildren(
    node('h2', '意味照合　' + verdicts[comparison.status]),
    node('small', comparisonId),
  );
  const evidence = node('pre', referenceText(references));
  if (live) {
    const fold = createFold('chat-evidence', '照合した根拠');
    fold.count.textContent = references.length + '件';
    fold.element.append(evidence);
    panel.append(fold.element);
  } else panel.append(evidence);
  const size = comparison.findings.length + (comparison.status === 'clear' ? comparison.candidates.length : 0);
  if (live) {
    const fold = createFold('chat-comparison', comparison.status === 'clear' ? '生成の候補' : '照合の指摘');
    fold.count.textContent = size + '件';
    fold.element.append(cards);
    // 照合を頼んだ直後の結果を、閉じた中に出さない。
    fold.element.open = true;
    panel.append(fold.element);
  } else panel.append(cards);
  for (const f of comparison.findings) {
    const card = node('article', '');
    card.append(
      node('strong', verdicts[f.status] + ' · ' + f.part),
      node('p', '根拠　' + f.evidenceIds.join(' / ')),
      node('p', '影響　' + f.impact),
      node('p', '確認　' + f.question),
      node('p', '解消案　' + f.resolution),
    );
    cards.append(card);
  }
  if (live)
    showConflicts().then((ready) => {
      // 詳細の一覧を出せたときは、同じ指摘を2か所に並べない。
      if (ready && comparison.status !== 'clear' && cards.isConnected) cards.remove();
    });
  if (comparison.status !== 'clear')
    panel.append(
      node('p', '依頼や根拠を修正して再照合してください。未解決のまま差分は生成できません。'),
      ...(live ? [node('p', '直し方は、下の「矛盾の詳細と直し方」で選べます。')] : []),
    );
  else
    comparison.candidates.forEach((c, i) => {
      const candidateId = 'C' + (i + 1);
      const card = node('article', '');
      const choose = node('button', '差分生成を確認');
      choose.setAttribute('aria-label', '差分生成を確認 ' + candidateId);
      choose.onclick = () => {
        if (card.isConnected) run('generate', { comparisonId, candidateId });
      };
      card.append(
        node('strong', candidateId + ' · ' + c.approach),
        node(
          'p',
          c.targets
            .map((t) => (isNew(t.path) ? '新規 ' : '') + t.path + ' › ' + t.functionName)
            .join(' / '),
        ),
        node('p', '根拠　' + c.evidenceIds.join(' / ')),
        node('p', '理由　' + c.reason),
        node('p', 'リスク　' + c.risk),
        node('p', '確認テスト　' + c.tests.join(' / ')),
        node('p', '推奨判断　' + c.recommendation),
      );
      if (live) card.append(choose);
      cards.append(card);
    });
  panel.hidden = false;
  if (live) {
    progress.textContent =
      comparison.status === 'clear'
        ? '照合済み → 候補を選んで差分生成の内容を確認してください。'
        : '照合結果を確認し、依頼や根拠を修正してください。';
    document.dispatchEvent(new CustomEvent('ach:workflow', { detail: 'choose' }));
    panel.focus();
  }
}

// 画面の内容を左右する設定と接続の版。資料の本文は一覧に含まれないため別に比べる。
// 前回の送信結果と取得の混雑は接続の版に関係しないため、内容の変更と扱わない。
const displayed = () =>
  JSON.stringify([
    shown.config,
    { ...settings, claudeVerified: undefined, busy: undefined, authUrl: undefined },
  ]);
function resync() {
  if (nav.dataset.projectState === 'ready' && active && !$('workspace').hidden) recheck();
}

// 上限による省略と保護による除外を、送信前に件数と名前で示す。機密を疑う名前は件数だけにする。
function showCoverage({ coverage, impact }, draft, reference) {
  const panel = $('coverage');
  panel.replaceChildren(
    node('p', draft.allowNewFiles ? '新規ファイルの追加　許可' : '新規ファイルの追加　禁止'),
  );
  const names = [...sources.querySelectorAll('input:checked')].map((box) => box.dataset.name);
  names.push(...reference.targetPaths);
  if (names.length) panel.append(node('p', '添付する資料　' + names.join('、')));
  if (coverage) {
    panel.append(
      node(
        'p',
        '対象 ' +
          coverage.total +
          ' 件 · 本文を送信 ' +
          coverage.included +
          ' 件 · 上限（128 KiB）のため本文を省略 ' +
          coverage.omitted.length +
          ' 件 · 機密・形式・サイズなどの保護で除外 ' +
          coverage.excluded +
          ' 件',
      ),
    );
    if (coverage.omitted.length)
      panel.append(
        node(
          'p',
          '省略したファイルもパスは送信し、案の対象に選べます。その場合は差分生成で全文を送ります。本文を必ず照合したいファイルは、依頼文にパスを書くか参考ファイルとして添付してください。',
        ),
        longText('本文を省略したファイル', coverage.omitted.join('\n')),
      );
    if (coverage.excluded)
      panel.append(
        longText(
          '保護のため対象から除外したファイル',
          [
            ...coverage.excludedPaths,
            '名前を表示しないファイル ' + (coverage.excluded - coverage.excludedPaths.length) + ' 件',
          ].join('\n'),
        ),
        node('small', '除外したファイルは AI に名前も送らず、変更の対象にもできません。'),
      );
  }
  if (impact)
    panel.append(
      node(
        'p',
        '採用案の影響　リスク ' +
          [impact.risk, ...impact.reasons, ...impact.features, ...impact.documents, ...impact.tests].join(
            ' · ',
          ),
      ),
    );
}

async function run(kind, choice) {
  if ($('workspace').hidden || $('draft').disabled) return;
  if (hold) {
    notice('案件の確認後に、もう一度操作してください。');
    return;
  }
  const version = generation;
  const ids = scope();
  const key = deliveryKey();
  const consultation = consulting;
  const asking = consultation && kind === 'preview';
  if (consultation && kind === 'send') return;
  const sendingNow = kind === 'send' || asking;
  // 回答を得られなかったときは、選択した資料を戻して依頼文と一緒に見直せるようにする。
  function restore() {
    if (!dispatched || !consulting) return;
    restoreExtras(question);
    inspect();
  }
  let dispatched = false,
    evidence = '',
    trace = '';
  const reference = attachments();
  const question = asking
    ? {
        ...reference,
        ai: $('ai').value,
        request: $('request').value,
        // 画面を開いた後に Codex へログインし直していたら、サーバーが送信を拒否する。
        ...($('ai').value === 'Codex' ? { codexVersion: settings?.codexVersion } : {}),
      }
    : null;
  // 押した時点の内容を控える。再確認で画面が更新されても、控えと違うものは送らない。
  const pinned = displayed();
  const pinnedMaterials = materials;
  const pinnedImpact = shown.impact;
  let recorded;
  const intact = () =>
    displayed() === pinned &&
    materials === pinnedMaterials &&
    [pinnedImpact, recorded].includes(shown.impact);
  function changed() {
    // 復帰を伴わない変更はまだ表示していないため、最新の内容に更新する。
    const stale = intact();
    notice(
      '未送信です。準備中に資料・設定・接続のいずれかが変わりました。入力は残しています。表示を確認し、「' +
        $('preview').textContent +
        '」をもう一度押してください。' +
        trace,
    );
    if (stale) resync();
  }
  const draft = asking || !['preview', 'generate'].includes(kind) ? null : implementationDraft(choice);
  const body = outgoing;
  const analysisPaths = kind === 'impact' ? files.paths() : [];
  if (kind !== 'impact' && view === 'impact') return;
  if (kind !== 'impact' && (!requirements() || (kind === 'send' && !body))) return;
  busy(true);
  if (kind === 'preview' || kind === 'impact') clearComparison();
  invalidate();
  if (sendingNow) sending.set(key, version);
  notice(sendingNow ? '送信中です。再送しないでください。' : '確認中…');
  try {
    if (!(await verify(version, ids.projectId)) || version !== generation) return;
    if (kind === 'impact') {
      const targets = analysisPaths.map((file) => ({ file }));
      if (!targets.length || (consulting && view !== 'impact')) return;
      const report = await post('/api/implementation/impact', { ...ids, targets });
      if (hold) await hold.promise;
      if (version === generation)
        refresh(selectedId, '分析しました。対象ファイルを選択してください。', report.caution);
      return;
    }
    if (!intact()) {
      changed();
      return;
    }
    if (asking) {
      const review = await post(consultEndpoint, { ...question, action: 'preview' });
      if (!(await verify(version, ids.projectId)) || version !== generation || view === 'impact')
        return;
      trace = ' 追跡ID ' + review.traceId;
      if (!review.confirmation || review.materials !== pinnedMaterials || !intact()) {
        changed();
        return;
      }
      // 同意は、示した箇所だけでなく、その時の質問・資料・設定にも結び付ける。
      const consent = JSON.stringify([
        question,
        pinned,
        pinnedMaterials,
        review.cautions,
        review.moreCautions,
      ]);
      if (review.cautions?.length && choice?.acknowledged !== consent) {
        const confirm = node('button', '機密ではないことを確認して送信');
        confirm.className = 'primary';
        confirm.onclick = () => run('preview', { acknowledged: consent });
        showDoubts(review, confirm);
        doubts.focus();
        notice('まだ送信していません。示した箇所を確認してください。');
        return;
      }
      resetExtras();
      dispatched = true;
      const result = await post(consultEndpoint, {
        ...question,
        action: 'send',
        approved: true,
        confirmation: review.confirmation,
        ...(review.cautions?.length ? { acknowledged: true } : {}),
      });
      evidence =
        result.delivery === 'received'
          ? '送信済み・回答受信済み'
          : result.delivery === 'sent'
            ? '送信済み'
            : '送信状態不明';
      if (version !== generation) return;
      if (
        !(await verify(version, ids.projectId, active.revision, evidence + trace + '。')) ||
        version !== generation
      )
        return;
      if (result.status !== 'answered') restore();
      transcript.push({ request: question.request, ai: question.ai, ...result });
      $('history').replaceChildren();
      renderHistory(historyData);
      notice(
        evidence +
          '。' +
          (result.status === 'answered'
            ? '回答を表示しました。変更・承認は行っていません。'
            : outcome(result) +
              ' 入力と選択した資料は残しています。' +
              (result.status === 'unknown'
                ? '再送せず利用状況を確認してください。'
                : '自動では再送しません。')) +
          trace,
      );
      $('history-fold').open = true;
      $('history').focus();
      return;
    }
    if (sendingNow) {
      const result = await post(chatEndpoint, { ...body, action: 'send', approved: true });
      if (hold) await hold.promise;
      if (version !== generation) return;
      if (result.status === 'success' && result.checksPassed !== false) {
        document.dispatchEvent(new CustomEvent('ach:workflow', { detail: 'approve' }));
        $('request').value = '';
        // 添付と新規作成の許可は、送信ごとに選び直す。
        $('allow-new').checked = false;
        resetExtras();
        clearFollow();
      }
      if (result.status === 'compared') {
        if (!(await verify(version, ids.projectId)) || version !== generation) return;
        showComparison(result);
        notice('意味照合が完了しました。差分はまだ生成していません。');
        return;
      }
      lastFailure = result.status === 'invalid' ? result : undefined;
      // 結果は履歴で確かめるよう案内するため、閉じていても開く。
      $('history-fold').open = true;
      refresh(
        result.resultId,
        outcome(result) +
          ' · ' +
          result.resultId +
          '。履歴を確認してください。',
        result.caution,
      );
      return;
    }
    if (draft.targetScope === 'all' && !choice) {
      // 個別の影響分析の代わりに、対象の版だけをサーバーで記録する。
      const report = await post('/api/implementation/impact', { ...ids, scope: 'all' });
      if (version !== generation || view === 'impact') return;
      active.analysisId = report.id;
      analyzed = [];
      $('impact').textContent = wholeText(report.id);
      // 自分の記録は内容の変更と扱わない。記録前の内容を読んだ再確認はやり直す。
      recorded = shown.impact = impactVersion(report);
      if (hold) resync();
    }
    const { previewId } = await post(chatEndpoint, { ...draft, action: 'preview' });
    if (version !== generation || view === 'impact') return;
    const input = { ...draft, previewId };
    const review = await post(chatEndpoint, { ...input, action: 'providerPreview' });
    // 確認内容を作った後に取り直し、選択時に表示した資料と同じ本文であることを確かめる。
    const latest =
      reference.sourceIds.length + reference.targetPaths.length
        ? await post(consultEndpoint, { ...reference, action: 'inspect' }).catch(() => ({}))
        : { materials: '' };
    if (!(await verify(version, ids.projectId)) || version !== generation) return;
    if (view === 'impact') return;
    if (latest.materials !== pinnedMaterials || !intact()) {
      changed();
      return;
    }
    if (review.reused) {
      showComparison(review);
      notice('照合済みの同じ依頼を表示しています。再送していません。');
      return;
    }
    if (review.analysisId !== active.analysisId) throw new Error();
    outgoing = { ...input, confirmation: review.confirmation };
    $('destination').textContent = [
      review.endpoint,
      review.payload.model,
      review.analysisId,
      review.targetVersion,
      ...(review.coverage
        ? ['すべてのファイル ' + review.coverage.total + ' 件']
        : review.targetPaths.map(
            (path) => (review.newPaths?.includes(path) ? '新規 ' : '') + path,
          )),
    ].join(' · ');
    showCoverage(review, draft, reference);
    $('payload').textContent = JSON.stringify(review.payload, null, 2);
    const stage = choice
      ? '選択案 ' + choice.candidateId + ' の差分生成'
      : '意味照合・候補比較（差分なし）';
    $('stage').textContent = stage + '　外部送信の確認';
    $('references').textContent =
      '抜粋の参照先（照合用のIDと位置はローカル表示のみ）\n' +
      referenceText(review.references ?? []);
    $('send').textContent = draft.ai + ' に送信';
    if (review.cautions?.length) {
      doubtful = true;
      const label = node('label', '');
      const box = Object.assign(document.createElement('input'), { type: 'checkbox' });
      box.oninput = () => {
        doubtful = !box.checked;
        outgoing.acknowledged = box.checked;
        requirements();
      };
      label.append(box, ' 示された箇所を確認し、機密ではないと判断しました');
      showDoubts(review, label);
    }
    $('confirmation').hidden = false;
    $('payload').focus();
    notice('まだ送信していません。');
  } catch (error) {
    if (version !== generation) return;
    if (asking) {
      if (!evidence && error.consultation) {
        if (error.consultation.delivery === 'none') {
          restoreExtras(question);
          notice(
            error.message + ' 入力と選択は残しています。表示を確認してから、もう一度送信してください。',
          );
          resync();
          return;
        }
        if (error.consultation.stage === 'recheck') {
          try {
            if (!(await verify(version, ids.projectId, active.revision, error.message + ' ')))
              return;
          } catch {
            if (version !== generation) return;
            stop();
          }
          notice(error.message + ' 案件と接続を確認し、履歴・設定を更新してください。');
        } else {
          if (error.consultation.reason !== 'disabled') restore();
          notice(error.message);
        }
      } else if (!dispatched)
        notice(
          '未送信です。送信前の確認を完了できませんでした。入力と選択は残しています。接続を確認し、もう一度送信してください。' +
            trace,
        );
      else {
        restore();
        notice(
          (evidence || '送信状態不明') +
            '。確認できません。再送せず利用状況を確認してください。' +
            trace,
        );
      }
      return;
    }
    // 送信の直前に止まった場合も、サーバーは外部へ送っていない。
    if (error.unsettled) {
      if (hold) await hold.promise;
      if (version === generation)
        showUnsettled('未送信です。入力と選択は残しています。\n\n' + error.message);
      return;
    }
    if (draft && error.status === 409) {
      // 途中の変更はサーバーも拒否する。再確認の結果を待ち、変わっていれば理由とやり直し方を示す。
      if (hold) await hold.promise;
      if (version !== generation) return;
      if (!intact()) {
        changed();
        return;
      }
    }
    notice(
      sendingNow
        ? error.status === 409
          ? '対象・接続・確認内容を再照合できません。再送せず履歴を確認してください。'
          : '通信が完了せず送信を確認できません。再送せず履歴・利用状況を確認してください。'
        : error.status === 409
          ? error.message
          : '確認できません。入力と設定を見直し、履歴・設定を更新してください。',
    );
  } finally {
    if (sendingNow && sending.get(key) === version) {
      sending.delete(key);
      if (
        version !== generation &&
        deliveryKey() === key &&
        !$('workspace').hidden &&
        $('draft').disabled
      ) {
        busy(false);
        notice('以前の送信が終了しました。履歴・設定を更新してください。');
      }
    }
    if (version === generation) busy(false);
  }
}
function implementationDraft(choice) {
  const whole = files.whole();
  const targetPaths = whole ? [] : checked('targets');
  const reference = attachments();
  return {
    ...scope(),
    ai: $('ai').value,
    templateId: $('template').value,
    ruleIds: checked('rules'),
    ...(followId ? { historyId: followId } : {}),
    request:
      (followId ? '前案の文脈\n' + $('context').value + '\n\n追加指示\n' : '') + $('request').value,
    policy: {
      allowedPaths: targetPaths,
      deniedPaths: [],
      maxFiles: targetPaths.length || 25,
      maxLines: Number($('limit').value),
    },
    ...(whole ? { targetScope: 'all' } : {}),
    ...($('allow-new').checked ? { allowNewFiles: true } : {}),
    ...(reference.sourceIds.length ? { sourceIds: reference.sourceIds } : {}),
    ...(reference.targetPaths.length ? { attachedPaths: reference.targetPaths } : {}),
    targetPaths,
    chatStage: choice ? 'generate' : 'compare',
    ...choice,
  };
}
for (const id of ['draft', 'scope', 'ai'])
  $(id).oninput = (event) => {
    clearComparison();
    invalidate();
    if ($('rules').contains(event.target)) {
      manual = true;
      $('source').textContent = '手動';
    }
    requirements();
  };
$('request').onkeydown = (event) => {
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    event.repeat ||
    event.key !== 'Enter' ||
    !(event.ctrlKey || event.metaKey)
  )
    return;
  event.preventDefault();
  if (!consulting) run('preview');
};
$('cancel').onclick = () => {
  clearFollow();
  requirements();
};
$('back').onclick = () => {
  invalidate();
  document.dispatchEvent(new CustomEvent('ach:workflow', { detail: 'request' }));
  $('request').focus();
};
$('preview').onclick = () => run('preview');
$('send').onclick = () => run('send');
$('analyze').onclick = () => run('impact');
$('task').onchange = () => {
  if (
    active &&
    $('request').value &&
    !window.confirm('依頼文の下書きを破棄してタスクを切り替えますか？')
  ) {
    $('task').value = active.taskId;
    return;
  }
  const url = new URL(location.href);
  // 再確認中の変更も URL に残し、確認後に元のタスクへ戻さない。
  const { projectId, taskId } = scope();
  if (projectId) {
    url.searchParams.set('taskId', taskId);
    url.searchParams.set('projectId', projectId);
    const plan = $('task').selectedOptions[0]?.dataset.planId;
    if (plan) url.searchParams.set('planId', plan);
    else url.searchParams.delete('planId');
    window.history.replaceState(null, '', url);
  }
  resetDraft();
  refresh();
};
$('connect').addEventListener('click', invalidate);
$('reload').onclick = () => {
  const { projectState } = nav.dataset;
  if (projectState === 'error') document.dispatchEvent(new CustomEvent('ach:project-resync'));
  // 再確認の失敗中は照合だけをやり直し、待機中の回答を捨てない。
  else if (!hold) refresh();
  else if (projectState === 'ready') recheck();
};
document.addEventListener('ach:project-state', projectChanged);
refresh();
