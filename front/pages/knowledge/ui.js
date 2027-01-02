import { api } from '../../api/client.js';
import { bindFold, entryFolds, reveal } from '../../shared/fold.js';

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

function render(doc, entry, { lists, found, records, searchSource, confirm, folds }) {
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
  for (const name of ['trace', 'proposal']) folds(get('.' + name), entry.id + ' ' + name);
  return section;
}

export async function start(doc, request) {
  const get = (id) => doc.getElementById(id);
  const record = get('record'),
    search = get('search'),
    workspace = get('workspace'),
    status = get('status'),
    results = get('results');
  const main = doc.querySelector('main');
  const dialog = main.querySelector('dialog');
  bindFold(get('results-fold'), 'knowledge-results');
  const folds = entryFolds();
  const { category, sourceId } = record.elements;
  const nav = get('app-nav').dataset;
  const recovery = get('recovery'),
    recover = get('recover'),
    acknowledge = get('acknowledge');
  // ナビの再照合で破棄する表示処理と、サーバーに届いた登録の状態を分ける。
  let registration;
  // 観点表への追加を送信した後の状態。応答と画面の再照合のどちらが先でも、両方を終えてから結果を示す。
  let adding;
  // 保存前の照合だけを行っている操作。画面の再照合で中断したら interrupted に移し、照合後に示す。
  let attempt;
  let interrupted;
  // 画面を離れる前のフォーカスと、上部に示した保存結果。再照合の後に戻す。
  let leave;
  let said = '';
  let projectId,
    revision = 0,
    verifying = false,
    needsRefresh = true,
    busy = false,
    retired = false;
  function clear(message) {
    if (dialog.open) dialog.close();
    recovery.hidden = true;
    get('outcome').textContent = '';
    workspace.hidden = true;
    workspace.inert = true;
    results.replaceChildren();
    get('results-count').textContent = '';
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
  function stop(message) {
    if (retired) return;
    retired = true;
    attempt = interrupted = undefined;
    clear(message);
  }
  // 登録を送信した後に作業対象を確認できなくなった場合は、入力を残し、再読み込みせずに確かめられるようにする。
  const sentEntry = () => registration ?? (interrupted?.reason && interrupted);
  function keepEntry() {
    if (retired) return;
    const entry = sentEntry();
    results.replaceChildren();
    get('results-count').textContent = get('count').textContent = '';
    get('warning').textContent = '';
    get('retry').hidden = true;
    acknowledge.hidden = true;
    // 案件の切替中は、入力も案内も見せない。
    const failed = nav.projectState === 'error';
    workspace.hidden = recovery.hidden = recover.hidden = !failed;
    status.textContent = failed ? '作業対象を確認できません。' : '作業対象が未確定です。';
    lock();
    if (!failed) return;
    let text =
      '事例は登録済みです。もう一度登録せず、「保存結果を再取得」を押して一覧で確認してください。';
    if (!registration)
      text =
        entry.unsaved +
        entry.reason +
        '入力は残していますが、再読み込みすると消えます。「保存結果を再取得」を押すと、作業対象を確認し直します。';
    else if (!registration.saved)
      text =
        '登録できたかどうか、まだ分かりません。もう一度登録せず、「保存結果を再取得」を押して一覧で確認してください。' +
        '入力は残していますが、再読み込みすると消えます。再読み込みした場合も、登録し直す前に一覧で確認してください。';
    if (entry.told) get('outcome').textContent = text;
    else tell(get('outcome'), text);
    entry.told = true;
  }
  // 入力を残せない停止では、保存の状態だけを短く示す。案件が変わった場合には使わない。
  function outcomeNote() {
    if (adding?.result) return '観点は追加済みです。';
    if (adding) return '観点を追加できたかは、再読み込みして事例の「追加済み」で確認してください。';
    return (attempt ?? interrupted)?.unsaved ?? '';
  }
  // 利用者が押した操作の結果を、操作した場所に示して読めるようにする。
  function tell(element, text) {
    const target = element.isConnected ? element : status;
    target.textContent = text;
    if (target === status) said = text;
    reveal(target);
    target.tabIndex = -1;
    target.focus();
  }
  function announce() {
    if (!interrupted || busy || verifying || !aligned()) return;
    const { message, unsaved, next, reason } = interrupted;
    interrupted = undefined;
    tell(
      message,
      unsaved + (reason ?? '画面を離れたため中断しました。') + '入力は残しています。' + next,
    );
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
    if (nav.projectState !== 'ready') return false;
    if (nav.activeProjectId !== projectId) {
      mismatch();
      return false;
    }
    return true;
  }
  async function current(version) {
    if (version !== revision || !aligned()) return;
    let data;
    try {
      data = await request('/api/projects', { cache: 'no-store' });
    } catch {
      if (version === revision && !registration)
        stop('プロジェクトを確認できません。再読み込みしてください。' + outcomeNote());
      return;
    }
    if (version !== revision || !aligned()) return;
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
    const disabled = retired || nav.projectState !== 'ready' || verifying;
    workspace.inert = disabled || busy || !!registration?.sending || !!adding;
    record.inert = search.inert = !!registration;
    record.querySelector('button').disabled = !!registration;
    // 結果不明のときも、一覧と出典はキーボードで読めるようにする。
    for (const control of results.querySelectorAll('.proposal, .trace button')) {
      control.inert = !!registration;
    }
    recovery.inert = disabled && !(!retired && nav.projectState === 'error' && sentEntry());
    dialog.inert = disabled;
  }
  async function verify() {
    if (!aligned()) return;
    const version = revision;
    verifying = true;
    lock();
    try {
      if (await current(version)) status.textContent = said;
    } finally {
      if (version === revision) {
        verifying = false;
        lock();
      }
    }
    if (version === revision && !retired) await settle();
  }
  // 再照合を終えた後に、離れている間に中断した操作か、届いた保存結果を示す。
  async function settle() {
    if (adding) return settleAdding();
    announce();
    // 照合中は入力欄を無効にするため、離れる前の入力位置に戻す。
    if (doc.activeElement === doc.body && leave?.isConnected) leave.focus({ preventScroll: true });
    leave = undefined;
  }
  async function settleAdding() {
    if (!adding?.done || verifying || (adding.left && busy) || !aligned()) return;
    const version = revision;
    if (adding.error?.status === 403) return stop(adding.error.message);
    // ここで再照合に追い越された場合は、次の照合の後に示す。
    if (!(await current(version)) || version !== revision || !adding) return;
    const { message, showItem, list, result, error, left } = adding;
    adding = undefined;
    lock();
    let text =
      error instanceof TypeError
        ? '追加の結果を受け取れませんでした。もう一度「追加内容を確認」を押してください。追加済みなら重複しません。'
        : error?.message;
    if (result) {
      const { created, item } = result;
      showItem(list, item);
      text =
        (created ? '追加しました。' : '登録済みです。既存の出典を保持しました。') +
        item.id +
        ' / 出典 ' +
        (item.sourceKnowledgeId ?? 'なし');
    }
    if (left) tell(message, text);
    else message.textContent = text;
  }
  // ナビによる切替は再読み込みを伴う。旧ページの処理は再開しない。
  // 保存する操作は unsaved と next を渡し、保存前に中断したときの案内に使う。
  async function run(work, message = status, guide) {
    if (registration || (adding && guide) || busy || verifying || !aligned()) return;
    const version = revision;
    said = '';
    busy = true;
    attempt = guide && { message, ...guide };
    const previousFocus = doc.activeElement;
    lock();
    status.textContent = '読み込み中…';
    try {
      const project = await current(version);
      if (project && version === revision && aligned()) {
        status.textContent = '';
        attempt = undefined;
        await work(version);
      }
    } catch (error) {
      if (retired || version !== revision) return;
      status.textContent = '';
      if (workspace.hidden || error.status === 403) stop(error.message);
      else if (await current(version)) message.textContent = error.message;
    } finally {
      if (version === revision) {
        busy = false;
        attempt = undefined;
        lock();
      }
      if (
        version === revision &&
        !retired &&
        doc.activeElement === doc.body &&
        workspace.contains(previousFocus)
      ) {
        if (record.contains(previousFocus) && !get('create').open)
          get('create').querySelector('summary').focus();
        else previousFocus.focus();
      }
    }
  }
  function confirm(entry, list, value, message, showItem) {
    if (registration || adding || busy || verifying || dialog.open || !aligned()) return;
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
      return run(
        async () => {
          const sent = { message, showItem, list };
          adding = sent;
          lock();
          message.textContent = '追加しています…';
          try {
            sent.result = await request(
              '/api/inspection',
              post({
                action: 'addItem',
                projectId,
                checklistId: list.id,
                text: value,
                sourceKnowledgeId: entry.id,
              }),
            );
          } catch (error) {
            sent.error = error;
          }
          sent.done = true;
          await settleAdding();
        },
        message,
        {
          unsaved: '観点表に追加していません。',
          next: 'もう一度「追加内容を確認」を押してください。',
        },
      );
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
    get('results-fold').open = true;
    return run((version) => refresh(version, id), get('count'));
  }
  async function refresh(version, sourceFilter = '') {
    const q = registration ? '' : search.elements.q.value.trim();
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
      request('/api/knowledge?' + new URLSearchParams({ projectId, q }), { cache: 'no-store' }),
      load('inspection', '観点表・確認記録'),
      load('security', 'セキュリティ結果'),
      load('testing', 'テスト結果'),
    ]);
    const project = await current(version);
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
        render(doc, entry, { lists, found, records, searchSource, confirm, folds }),
      ),
    );
    get('results-count').textContent = entries.length + '件';
    get('count').textContent = entries.length
      ? entries.length +
        ' 件の事例' +
        (sourceFilter ? ' · 同じ出典' : q ? ' · 類似度順' : ' · 新着順')
      : q
        ? '該当する事例がありません。検索語を変えてください。'
        : 'まだ事例がありません。「事例を登録」から始めてください。';
    workspace.hidden = false;
    return entries;
  }
  search.onsubmit = (event) => {
    event.preventDefault();
    get('results-fold').open = true;
    return run(refresh, get('count'));
  };
  get('clear').onclick = () => searchSource('');
  function finishRegistration(reset) {
    registration = undefined;
    recovery.hidden = true;
    get('outcome').textContent = '';
    if (reset) {
      record.reset();
      category.onchange();
      get('create').open = false;
    }
    lock();
  }
  async function reconcile() {
    if (!registration || registration.sending || !aligned()) return;
    const version = revision;
    const outcome = get('outcome');
    // 登録を押した結果だけにフォーカスを移す。後の再照合では読んでいる位置を奪わない。
    const report = (text) => {
      if (registration.told) outcome.textContent = text;
      else tell(outcome, text);
      registration.told = true;
    };
    recovery.hidden = false;
    recover.hidden = acknowledge.hidden = true;
    outcome.textContent = '保存結果を確認しています…';
    status.textContent = '';
    search.reset();
    // 保存できたかを一覧で確かめる必要があるため、閉じていても開く。
    if (!registration.saved) get('results-fold').open = true;
    let entries;
    try {
      if (await current(version)) entries = await refresh(version);
    } catch {
      // 取得に失敗しても登録は再送しない。再試行は GET だけに限定する。
    }
    if (version !== revision || !aligned()) return;
    if (!entries) {
      get('count').textContent = '';
      recover.hidden = false;
      report(
        registration.saved
          ? '事例は登録済みです。一覧を取得できません。再登録せず、保存結果を再取得してください。'
          : '登録できたかどうか分かりません。保存結果を取得できないため、再登録せず、保存結果を再取得してください。',
      );
      return;
    }
    needsRefresh = false;
    if (registration.saved) {
      finishRegistration(true);
      tell(status, '登録しました。');
      return;
    }
    const { input } = registration;
    const matches = entries.filter((entry) =>
      ['category', 'title', 'cause', 'solution', 'sourceId'].every(
        (key) => (entry[key] ?? '') === input[key].trim(),
      ),
    );
    registration.matched = matches.length > 0;
    acknowledge.hidden = false;
    lock();
    report(
      '登録の応答を受け取れませんでした。' +
        (matches.length
          ? '同じ内容の事例が ' +
            matches.length +
            ' 件あります。最新の一致候補：' +
            matches[0].id +
            '（' +
            matches[0].title +
            '）。確認後は入力を消去します。'
          : '同じ内容の事例は見つかりません。確認後に入力を編集できます。') +
        '一覧を確認してください。自動で再送しません。',
    );
  }
  recover.onclick = () => {
    if (recover.hidden || !sentEntry()) return;
    sentEntry().told = false;
    if (nav.projectState === 'ready') return reconcile();
    doc.dispatchEvent(new doc.defaultView.Event('ach:project-resync'));
  };
  acknowledge.onclick = () => {
    if (!registration || acknowledge.hidden || recovery.hidden || !aligned()) return;
    finishRegistration(registration.matched);
    get('create').querySelector('summary').focus();
  };
  record.onsubmit = (event) => {
    event.preventDefault();
    if (registration || adding) return;
    const error = record.querySelector('[role=alert]');
    error.textContent = '';
    const guide = {
      unsaved: '登録していません。',
      next: '内容を確認し、もう一度「登録する」を押してください。',
    };
    return run(
      async (version) => {
        const input = Object.fromEntries(new doc.defaultView.FormData(record));
        registration = { input, sending: true };
        lock();
        status.textContent = '事例を登録しています…';
        try {
          await request('/api/knowledge', post({ ...input, projectId }));
          registration.saved = true;
        } catch (e) {
          if ([400, 403, 409, 413].includes(e.status)) {
            finishRegistration(false);
            if (version === revision) throw e;
            if (e.status === 403) return stop(e.message);
            // 画面を離れた後に拒否された場合も、再照合を終えてから理由を示す。
            interrupted = { ...guide, message: error, reason: e.message };
            if (nav.projectState === 'error') return keepEntry();
            return needsRefresh && aligned() ? synchronize() : announce();
          }
        }
        registration.sending = false;
        if (nav.projectState === 'error') keepEntry();
        await reconcile();
      },
      error,
      guide,
    );
  };
  async function synchronize() {
    if (retired) return;
    // 再照合のたびに前の照合や保存処理の応答を無効にする。
    revision++;
    if (main.contains(doc.activeElement)) leave = doc.activeElement;
    if (adding) adding.left = true;
    else if (attempt) interrupted = attempt;
    else if (busy && !registration) needsRefresh = true;
    attempt = undefined;
    busy = verifying = false;
    lock();
    if (!nav.projectState || nav.projectState === 'loading') {
      status.textContent = '作業プロジェクトの確定を待っています。';
      get('retry').hidden = !!nav.projectState;
      return;
    }
    if (nav.projectState !== 'ready' || nav.activeProjectId === undefined) {
      needsRefresh = true;
      if (sentEntry()) return keepEntry();
      clear('作業対象が未確定です。再読み込みしてください。' + outcomeNote());
      interrupted = undefined;
      return;
    }
    get('retry').hidden = true;
    if (!registration || registration.sending) recovery.hidden = true;
    projectId ??= nav.activeProjectId;
    if (!aligned()) return;
    if (registration) {
      if (registration.sending) {
        status.textContent = '事例を登録しています…';
        return current(revision);
      }
      return reconcile();
    }
    if (!needsRefresh) return verify();
    needsRefresh = false;
    const version = revision;
    await run(refresh);
    if (version === revision && !retired) await settle();
  }
  doc.addEventListener('ach:project-state', synchronize);
  await synchronize();
}
if (typeof document !== 'undefined') start(document, api);
