import { api } from '../../api/client.js';

const post = (data) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
});
const purposes = {
  review: 'レビュー',
  security: 'セキュリティ',
  test: 'テスト',
  implementation: '実装',
};

function sources(records, inspection, security, testing) {
  const byId = new Map(records.map((row) => [row.id, row]));
  const found = new Map();
  function add(id, category, detail) {
    const row = byId.get(id);
    if (row) found.set(id, { ...row, category, detail });
  }
  for (const run of inspection?.inspections ?? []) {
    const failed = run.items.filter((item) => item.status === 'fail');
    if (failed.length && ['review', 'security', 'test'].includes(run.purpose))
      add(
        run.id,
        run.purpose,
        failed
          .map((item) => [item.text, item.location, item.reason].filter(Boolean).join(' · '))
          .join('\n'),
      );
  }
  for (const result of security?.results ?? []) {
    if (result.findings.length)
      add(result.id, 'security', result.findings.map((f) => f.reason).join('\n'));
  }
  for (const row of testing?.cases ?? []) {
    if (row.status === 'failed' && row.needsReview === false) add(row.id, 'test', '現在も失敗中');
    for (const run of row.runs ?? [])
      if (run.status === 'failed') add(run.id, 'test', '失敗した実行・' + row.id);
  }
  return found;
}

function render(doc, entry, { lists, found, records, searchSource, confirm }) {
  const section = doc.querySelector('main template').content.cloneNode(true);
  const get = (selector) => section.querySelector(selector);
  const form = get('form');
  const { text, checklistId } = form.elements;
  const button = form.querySelector('button');
  const message = form.querySelector('p');
  const category = Array.from(doc.querySelector('#record [name=category]').options).find(
    (o) => o.value === entry.category,
  );
  get('.eyebrow').textContent = category.textContent;
  get('h2').textContent = entry.title;
  const source = found.get(entry.sourceId) ?? records.find((r) => r.id === entry.sourceId);
  get('.trace summary').textContent = entry.sourceId
    ? '出典を見る · ' + (source?.title ?? entry.sourceId)
    : '手動登録 · 事例 ID を見る';
  get('.source').textContent = [
    '事例 ' + entry.id,
    entry.sourceId && '出典 ' + entry.sourceId,
    source?.detail,
    ...entry.specIds.map(
      (id) => '仕様 ' + id + ' ' + (records.find((r) => r.id === id)?.title ?? ''),
    ),
  ]
    .filter(Boolean)
    .join('\n');
  const trace = get('.trace button');
  trace.hidden = !entry.sourceId;
  trace.onclick = () => searchSource(entry.sourceId);
  get('.cause').textContent = entry.cause;
  get('.solution').textContent = entry.solution;
  text.value = entry.proposal;
  const added = get('.added');
  const displayed = new Set();
  function showItem(list, item) {
    if (item.sourceKnowledgeId !== entry.id || displayed.has(item.id)) return;
    displayed.add(item.id);
    const line = doc.createElement('p');
    line.textContent =
      '追加済み：' + list.title + ' (' + list.id + ') / ' + item.id + ' — ' + item.text;
    added.append(line);
  }
  for (const list of lists) {
    for (const item of list.items) showItem(list, item);
    checklistId.add(
      new doc.defaultView.Option(
        [purposes[list.purpose], list.title, list.id].join(' · '),
        list.id,
      ),
    );
  }
  button.disabled = !lists.length;
  form.onsubmit = (event) => {
    event.preventDefault();
    const destination = lists.find((list) => list.id === checklistId.value);
    const value = text.value.trim();
    if (!value || !destination) {
      message.textContent = '確認項目と追加先を指定してください。';
      return;
    }
    message.textContent = '';
    confirm(entry, destination, value, message, showItem);
  };
  return section;
}

export async function start(doc, request) {
  const get = (id) => doc.getElementById(id);
  const record = get('record'),
    search = get('search'),
    workspace = get('workspace'),
    status = get('status'),
    results = get('results');
  const dialog = doc.querySelector('main dialog');
  const { category, sourceId } = record.elements;
  const nav = get('app-nav').dataset;
  let projectId,
    verifying = 0,
    busy = false,
    retired = false;
  function stop(message) {
    if (retired) return;
    retired = true;
    if (dialog.open) dialog.close();
    workspace.hidden = true;
    workspace.inert = true;
    results.replaceChildren();
    record.reset();
    record.querySelector('[role=alert]').textContent = '';
    sourceId.replaceChildren();
    search.reset();
    get('project').textContent = '';
    get('warning').textContent = get('count').textContent = get('hint').textContent = '';
    dialog.querySelector('p').textContent = '';
    status.textContent = message;
    get('retry').hidden = false;
  }
  get('retry').onclick = () => doc.defaultView.location.reload();
  get('projects').href = '/projects' + doc.defaultView.location.hash;
  doc.defaultView.addEventListener('pagehide', () => stop('再読み込みしてください。'));
  doc.defaultView.addEventListener('pageshow', (event) => {
    if (event.persisted) doc.defaultView.location.reload();
  });
  // このページの対象は最初の ready で固定し、別 ID へ入力を引き継がない。
  function mismatch() {
    if (retired) return;
    stop('プロジェクトが切り替わりました。再読み込みしてください。');
    doc.dispatchEvent(new doc.defaultView.Event('ach:project-resync'));
  }
  function aligned() {
    if (retired || projectId === undefined) return false;
    if (nav.projectState !== 'ready') {
      stop('作業対象が未確定です。再読み込みしてください。');
      return false;
    }
    if (nav.activeProjectId !== projectId) {
      mismatch();
      return false;
    }
    return true;
  }
  async function current() {
    if (!aligned()) return;
    let data;
    try {
      data = await request('/api/projects', { cache: 'no-store' });
    } catch {
      stop('プロジェクトを確認できません。再読み込みしてください。');
      return;
    }
    if (!aligned()) return;
    if ((data.activeProjectId ?? '') !== projectId) {
      mismatch();
      return;
    }
    const project = data.projects.find((p) => p.id === projectId);
    if (!project) {
      stop('プロジェクトを選択してください。');
      get('projects').hidden = false;
    }
    return project;
  }
  function lock() {
    workspace.inert = retired || busy || verifying > 0;
    dialog.inert = retired || verifying > 0;
  }
  async function verify() {
    if (!aligned()) return;
    verifying++;
    lock();
    try {
      await current();
    } finally {
      verifying--;
      lock();
    }
  }
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible') verify();
  });
  doc.defaultView.addEventListener('focus', verify);
  // ナビによる切替は再読み込みを伴う。旧ページの処理は再開しない。
  async function run(work, message = status) {
    if (busy || verifying || !aligned()) return;
    busy = true;
    const previousFocus = doc.activeElement;
    lock();
    status.textContent = '読み込み中…';
    try {
      const project = await current();
      if (project && aligned()) {
        status.textContent = '';
        await work();
      }
    } catch (error) {
      if (retired) return;
      status.textContent = '';
      if (workspace.hidden || error.status === 403) stop(error.message);
      else if (await current()) message.textContent = error.message;
    } finally {
      busy = false;
      lock();
      if (!retired && doc.activeElement === doc.body && workspace.contains(previousFocus)) {
        if (record.contains(previousFocus) && !get('create').open)
          get('create').querySelector('summary').focus();
        else previousFocus.focus();
      }
    }
  }
  function confirm(entry, list, value, message, showItem) {
    if (busy || verifying || dialog.open || !aligned()) return;
    dialog.querySelector('p').textContent = [
      entry.title,
      entry.id,
      '追加先：' + purposes[list.purpose] + ' · ' + list.title + ' (' + list.id + ')',
      '確認項目：' + value,
    ].join('\n');
    dialog.querySelector('button').onclick = () => dialog.close();
    dialog.querySelector('.primary').onclick = () => {
      if (!dialog.open) return;
      dialog.close();
      return run(async () => {
        const { created, item } = await request(
          '/api/inspection',
          post({
            action: 'addItem',
            projectId,
            checklistId: list.id,
            text: value,
            sourceKnowledgeId: entry.id,
          }),
        );
        if (!(await current())) return;
        showItem(list, item);
        message.textContent =
          (created ? '追加しました。' : '登録済みです。既存の出典を保持しました。') +
          item.id +
          ' / 出典 ' +
          (item.sourceKnowledgeId ?? 'なし');
      }, message);
    };
    dialog.showModal();
  }
  function setSources(found) {
    function update(selected) {
      const optional = ['bug', 'ai'].includes(category.value);
      sourceId.required = !optional;
      sourceId.replaceChildren(
        new doc.defaultView.Option(optional ? '出典なし' : '出典を選択', ''),
      );
      for (const row of found.values()) {
        if (optional || row.category === category.value)
          sourceId.add(
            new doc.defaultView.Option(
              row.title + ' · ' + row.id,
              row.id,
              false,
              row.id === selected,
            ),
          );
      }
      sourceId.onchange = () => {
        const source = found.get(sourceId.value);
        get('hint').textContent = source
          ? [source.id, ...source.specIds, source.detail].join('\n')
          : optional
            ? '出典は省略できます。'
            : sourceId.length === 1
              ? 'この種別に該当する指摘・失敗がありません。'
              : '指摘または失敗した記録を選んでください。';
      };
      sourceId.onchange();
    }
    category.onchange = () => update('');
    update(sourceId.value);
  }
  function searchSource(id) {
    search.elements.q.value = id;
    search.elements.q.focus();
    return run(() => refresh(id), get('count'));
  }
  async function refresh(sourceFilter = '') {
    const q = search.elements.q.value.trim();
    results.replaceChildren();
    get('count').textContent = '検索中…';
    get('warning').textContent = '';
    const params = new URLSearchParams({ projectId });
    const unavailable = [];
    const load = async (path, label) => {
      try {
        return await request('/api/' + path + '?' + params);
      } catch {
        unavailable.push(label);
      }
    };
    const [data, inspection, security, testing] = await Promise.all([
      request('/api/knowledge?' + new URLSearchParams({ projectId, q })),
      load('inspection', '観点表・確認記録'),
      load('security', 'セキュリティ結果'),
      load('testing', 'テスト結果'),
    ]);
    const project = await current();
    if (!project) return;
    if ([data, inspection, security, testing].some((row) => row && row.projectId !== projectId)) {
      mismatch();
      return;
    }
    const { records } = project;
    const lists = inspection?.checklists ?? [];
    const found = sources(records, inspection, security, testing);
    setSources(found);
    get('project').textContent = project.name;
    get('warning').textContent = [
      unavailable.length ? unavailable.join('、') + 'を取得できません。再検索してください。' : '',
      inspection && !lists.length ? '追加先の観点表がありません。' : '',
    ]
      .join(' ')
      .trim();
    const entries = sourceFilter
      ? data.entries.filter((entry) => entry.sourceId === sourceFilter)
      : data.entries;
    results.replaceChildren(
      ...entries.map((entry) =>
        render(doc, entry, { lists, found, records, searchSource, confirm }),
      ),
    );
    get('count').textContent = entries.length
      ? entries.length +
        ' 件の事例' +
        (sourceFilter ? ' · 同じ出典' : q ? ' · 類似度順' : ' · 新着順')
      : q
        ? '該当する事例がありません。検索語を変えてください。'
        : 'まだ事例がありません。「事例を登録」から始めてください。';
    workspace.hidden = false;
  }
  search.onsubmit = (event) => {
    event.preventDefault();
    return run(() => refresh(), get('count'));
  };
  get('clear').onclick = () => searchSource('');
  record.onsubmit = (event) => {
    event.preventDefault();
    const error = record.querySelector('[role=alert]');
    error.textContent = '';
    return run(async () => {
      const input = Object.fromEntries(new doc.defaultView.FormData(record));
      await request('/api/knowledge', post({ ...input, projectId }));
      if (!(await current())) return;
      record.reset();
      category.onchange();
      search.reset();
      get('create').open = false;
      status.textContent = '登録しました。';
      try {
        await refresh();
      } catch {
        stop('登録済みです。再取得に失敗しました。');
      }
    }, error);
  };
  function synchronize() {
    if (retired) return;
    if (projectId !== undefined) {
      return verify();
    }
    if (!nav.projectState || nav.projectState === 'loading') {
      status.textContent = '作業プロジェクトの確定を待っています。';
      get('retry').hidden = !!nav.projectState;
      return;
    }
    if (nav.projectState !== 'ready' || nav.activeProjectId === undefined) {
      stop('作業対象が未確定です。再読み込みしてください。');
      return;
    }
    get('retry').hidden = true;
    projectId = nav.activeProjectId;
    return run(() => refresh());
  }
  doc.addEventListener('ach:project-state', synchronize);
  await synchronize();
}
if (typeof document !== 'undefined') start(document, api);
