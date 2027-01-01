import { api } from '/static/api/client.js';
import { bindFold, entryFolds, reveal } from '/static/shared/fold.js';
const byId = (id) => document.getElementById(id);
const choose = byId('choose-store'),
  folder = byId('store-folder'),
  check = byId('store-check');
const message = byId('store-status'),
  current = byId('current-store');
let preview;
async function request(action) {
  choose.disabled = folder.disabled = true;
  check.hidden = true;
  message.textContent = '確認中…';
  try {
    const body = { action };
    if (action === 'preview') body.folder = folder.value;
    if (action === 'move') Object.assign(body, preview, { current: current.textContent });
    const result = await api(
      '/api/projects/storage',
      action
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {},
    );
    message.textContent = '';
    if (result.cancelled) message.textContent = '変更を取り消しました。';
    else if (result.confirmation) {
      preview = result;
      byId('next-store').textContent = result.path;
      check.hidden = false;
      return;
    } else {
      current.textContent = result.path;
      if (result.restart) {
        message.textContent = '保存先を変更しました。すべてのサーバーを再起動してください。';
        return;
      }
    }
  } catch (error) {
    message.textContent = error.message;
  }
  choose.disabled = folder.disabled = !current.textContent;
}
choose.onclick = () => request('preview');
byId('move-store').onclick = () => request('move');
byId('cancel-store').onclick = () => request('cancel');
request();

let config,
  loadVersion = 0;
const field = (key) => byId('runner-' + key);
const commands = ['build', 'analysis', 'test'];
const names = ['language', 'version', 'manager', 'cwd', 'runtime', 'image', 'timeout'];
function fillRunner(r) {
  for (const key of names) field(key).value = r[key] ?? '';
  for (const key of commands) field(key).value = JSON.stringify(r[key] ?? []);
  field('files').value = (r.files ?? []).join('\n');
  field('approved').checked = Boolean(r.approved && r.detection === config.detection.revision);
}
function readRunner() {
  if (!field('runtime').value) return null;
  const r = Object.fromEntries(names.map((key) => [key, field(key).value.trim()]));
  r.timeout = Number(r.timeout);
  for (const key of commands) r[key] = JSON.parse(field(key).value);
  r.files = field('files')
    .value.split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  r.approved = field('approved').checked;
  r.detection = config.detection.revision;
  return r;
}
function showOptions() {
  const { options, limited } = config.detection;
  field('options').replaceChildren(
    ...options.map(
      (r, i) =>
        new Option(
          [
            r.cwd,
            r.conflict ? '競合・要確認' : '',
            r.language,
            r.version,
            r.manager,
            r.test,
            r.origin,
          ]
            .filter(Boolean)
            .join(' · '),
          String(i),
        ),
    ),
  );
  field('options').disabled = field('use').disabled = !options.length;
  field('status').textContent =
    (options.length ? options.length + ' 件の候補' : '未検出。手動で指定してください。') +
    (limited ? ' 一部は読取範囲外です。' : '') +
    (config.runner && config.runner.detection !== config.detection.revision
      ? ' 検出内容が変わりました。再確認して許可してください。'
      : '');
  field('options').onchange();
}
field('options').onchange = () => {
  const r = config.detection.options[field('options').selectedIndex];
  field('evidence').textContent = r
    ? (r.conflict ? '競合または所属不明です。指定とロックを確認してください。 ' : '') +
      r.origin +
      ' / 根拠　' +
      r.evidence.join('、')
    : '';
};
field('use').onclick = () => {
  const r = config.detection.options[field('options').selectedIndex];
  fillRunner({
    ...r,
    runtime: 'docker',
    timeout: 30,
    ...Object.fromEntries(commands.map((k) => [k, r[k] ? r[k].split(' ') : []])),
  });
};
field('fields').oninput = (event) => {
  if (event.target !== field('approved')) field('approved').checked = false;
};
field('detect').onclick = () => tools(false, true);
bindFold(byId('tools-fold'), 'settings-tools');
bindFold(byId('sources-fold'), 'settings-sources');
const toolFold = entryFolds();
function countTools() {
  for (const [name, id] of [
    ['tools', 'tool-list'],
    ['sources', 'tool-sources'],
  ]) {
    const boxes = Array.from(byId(id).querySelectorAll('input'));
    byId(name + '-count').textContent =
      'オン ' + boxes.filter((box) => box.checked).length + ' / ' + boxes.length + '件';
  }
}
byId('tool-list').onchange = byId('tool-sources').onchange = countTools;
async function tools(save = false, refresh = false) {
  const version = ++loadVersion;
  const fields = byId('tool-fields'),
    list = byId('tool-list'),
    status = byId('tool-status');
  fields.disabled = true;
  status.textContent = save ? '保存中…' : '確認中…';
  try {
    let options = {};
    if (save) {
      const { projectId, selectionRevision, revision } = config;
      const disabled = Array.from(
        fields.querySelectorAll(
          '#tool-list input:not(:checked), #tool-sources input:not(:checked)',
        ),
        (e) => e.value,
      );
      const tests = JSON.parse(byId('tool-tests').value);
      options = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId,
          selectionRevision,
          revision,
          disabled,
          tests,
          runner: readRunner(),
          confirmRunner: field('approved').checked,
        }),
      };
    }
    const data = await api('/api/implementation/tools', options);
    if (version !== loadVersion) return;
    if (
      refresh &&
      config.projectId === data.projectId &&
      config.selectionRevision === data.selectionRevision
    ) {
      if (config.detection.revision !== data.detection.revision) field('approved').checked = false;
      config.detection = data.detection;
      showOptions();
      fields.disabled = false;
      status.textContent = '再検出しました。';
      return;
    }
    config = data;
    fillRunner(data.runner ?? { cwd: '.', timeout: 30 });
    showOptions();
    byId('tool-project').textContent = '作業案件　' + data.name + ' · ' + data.projectId;
    list.replaceChildren();
    const sources = byId('tool-sources');
    sources.replaceChildren();
    for (const tool of [...data.tools, ...data.sourceSwitches]) {
      const row = document.createElement('div'),
        label = document.createElement('label'),
        toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.value = tool.name;
      toggle.checked = !data.disabled.includes(tool.name);
      label.append(toggle, ' ' + tool.name + ' · ' + tool.requirement + '　' + tool.description);
      const details = document.createElement('details'),
        summary = document.createElement('summary');
      summary.textContent = '処理内容';
      summary.setAttribute('aria-label', tool.name + ' の処理内容');
      details.append(summary, tool.detail);
      row.append(label, toolFold(details, tool.name));
      (data.tools.includes(tool) ? list : sources).append(row);
    }
    countTools();
    byId('tool-tests').value = JSON.stringify(data.tests, null, 2);
    fields.disabled = false;
    status.textContent = save ? 'Tool設定を保存しました。' : '';
  } catch (error) {
    if (version !== loadVersion) return;
    status.textContent =
      (save ? '保存を確認できません。再読込してください。' : '') +
      (error instanceof SyntaxError ? 'テスト定義の JSON を確認してください。' : error.message);
    if (error instanceof SyntaxError) {
      fields.disabled = false;
      reveal(byId('tool-tests'));
    }
  }
}
byId('save-tools').onclick = () => tools(true);
byId('reload-tools').onclick = () => tools();
document.addEventListener('ach:project-state', () => tools());
tools();

// 一覧の表示ではプロバイダーへ通信しない。
let snapshot = 0;
function connections() {
  const revision = ++snapshot;
  api('/api/github').then((data) => {
    if (snapshot === revision)
      byId('github-state').textContent = data.login ? '接続中 @' + data.login
        : data.code ? '承認待ち' : data.configured ? '未接続' : 'App 未設定';
  }).catch(() => {
    if (snapshot === revision) byId('github-state').textContent = '状態不明';
  });
  api('/api/ai-settings?summary').then((data) => {
    if (snapshot !== revision) return;
    const link = byId('claude-settings');
    link.href = '/ai-settings?view=claude' + location.hash;
    link.hidden = false;
    byId('codex-state').textContent = ({
      ready: 'ログイン済み', missing: '未導入', signedOut: '未ログイン',
      expired: '再ログインが必要', failed: '接続失敗',
    })[data.state] ?? '接続中…';
    byId('claude-state').textContent = data.claudeRejected ? '認証失敗・再設定が必要'
      : data.claudeVerified ? '認証済み（前回送信時）'
      : data.claudeConfigured ? '設定済み・未確認' : '未設定';
  }).catch(() => {
    if (snapshot === revision) byId('codex-state').textContent = '状態不明';
  });
}
window.addEventListener('pageshow', connections);
window.addEventListener('focus', connections);
