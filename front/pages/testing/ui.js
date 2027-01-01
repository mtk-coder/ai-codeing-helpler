import { bindCandidates, setupProposals, resetProposals, evidence } from './proposals.js';
import { api } from '../../api/client.js';
import { bindFold, entryFolds } from '../../shared/fold.js';

const kinds = { unit: '単体', integration: '結合', regression: '回帰' };
const labels = { pending: '未実施', passed: '成功', failed: '失敗', review: '要再確認' };
const json = (value) => JSON.stringify(value, null, 2);
const state = (row) => (row.needsReview ? 'review' : row.status);
// 条件が未確認の候補から作ったケースは、実測値を記録できない。
const blocked = (row) => Boolean(row.proposal?.incomplete) && !row.needsReview;

function parse(field, label) {
  try {
    return JSON.parse(field.value);
  } catch {
    field.focus();
    throw new Error(label + 'を JSON で入力してください。文字列は二重引用符で囲みます。');
  }
}

function generation(form) {
  const fields = form.elements;
  const itemId = fields.itemId.value;
  const data = {
    changeId: fields.changeId.value,
    designId: fields.designId.value,
    selectedItems: [{ checklistId: fields.checklistId.value, itemId }],
  };
  if (fields.importDesign.checked) return data;
  const selected = Array.from(form.ownerDocument.querySelectorAll('[name=kind]:checked'), (box) => box.value);
  if (!selected.length) throw new Error('テスト種別を選んでください。');
  const title = fields.title.value.trim();
  const precondition = fields.precondition.value.trim();
  const steps = fields.steps.value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (!title || !precondition || !steps.length)
    throw new Error('ケース名・前提条件・手順を入力してください。');
  data.scenarios = [
    {
      itemId,
      title,
      precondition,
      steps,
      kinds: selected,
      input: parse(fields.input, '入力値'),
      expected: parse(fields.expected, '期待値'),
    },
  ];
  return data;
}

function options(select, items) {
  select.replaceChildren();
  for (const item of items) {
    const option = select.ownerDocument.createElement('option');
    option.value = item.id;
    option.textContent = (item.title ?? item.text) + ' · ' + item.id;
    select.append(option);
  }
}

function configure(doc, records, lists) {
  const form = doc.querySelector('#generate');
  form.reset();
  const f = form.elements;
  options(
    f.changeId,
    records.filter((r) => r.id.startsWith('CHANGE-') && r.status !== 'superseded'),
  );
  options(
    f.designId,
    records.filter((r) => r.id.startsWith('DESIGN-')),
  );
  const tables = lists.filter((t) => t.purpose === 'test' && !t.deleted && t.items.length);
  options(f.checklistId, tables);
  f.checklistId.onchange = () =>
    options(f.itemId, tables.find((t) => t.id === f.checklistId.value)?.items ?? []);
  f.checklistId.onchange();
  const manual = doc.querySelector('#manual');
  f.importDesign.onchange = () => {
    manual.hidden = manual.disabled = f.importDesign.checked;
  };
  f.importDesign.onchange();
  form.querySelector('[role=alert]').textContent = '';
  const missing = [];
  if (!f.changeId.value) missing.push('変更案');
  if (!f.designId.value) missing.push('設計資料');
  if (!tables.length) missing.push('確認項目のあるテスト観点表（観点表管理）');
  form.hidden = missing.length > 0;
  doc.getElementById('direct').parentElement.hidden = form.hidden;
  doc.querySelector('#missing').textContent = missing.length
    ? missing.join('・') + 'を登録してから再読み込みしてください。'
    : '';
  return form;
}

function history(container, runs) {
  if (!runs.length) container.textContent = '記録はありません。';
  for (const run of [...runs].reverse()) {
    const entry = container.ownerDocument.createElement('article');
    function add(tag, text) {
      const node = container.ownerDocument.createElement(tag);
      node.textContent = text;
      entry.append(node);
      return node;
    }
    add(
      'h4',
      labels[run.status] + ' · ' + new Date(run.executedAt).toLocaleString('ja-JP'),
    ).className = run.status;
    add('p', run.id).className = 'meta';
    if ('error' in run) add('p', '実行例外：' + run.error);
    else add('pre', '実測値：' + json(run.actual));
    if (run.status === 'passed') add('p', '期待値と一致');
    for (const diff of run.diff ?? []) {
      const path = diff.path.map((key) => '[' + JSON.stringify(key) + ']').join('');
      add(
        'pre',
        '差分 $' +
          path +
          '\n期待値：' +
          (diff.unexpected ? '項目なし' : json(diff.expected)) +
          '\n実測値：' +
          (diff.missing ? '欠落' : json(diff.actual)) +
          (diff.unexpected ? '（余分な項目）' : ''),
      );
    }
    if (run.cause) add('p', '原因候補：' + run.cause);
    if (run.suggestion) add('p', '修正案：' + run.suggestion);
    container.append(entry);
  }
}

function renderCase(doc, row, bind, folds) {
  const card = doc.querySelector('main template').content.firstElementChild.cloneNode(true);
  const put = (selector, text) => {
    card.querySelector(selector).textContent = text;
  };
  put('.badge', labels[state(row)]);
  card.querySelector('.badge').classList.add(state(row));
  put('.kind', kinds[row.kind]);
  put('strong', row.title);
  put('.fold-note', blocked(row) ? '条件が未確認' : '');
  put(
    '.meta',
    [row.id, row.changeId, row.designId, ...row.specIds, row.checklistId, row.itemId].join(' / '),
  );
  put('.point', '観点：' + (row.point ?? row.itemId));
  put('.precondition', '前提条件：' + row.precondition);
  for (const step of row.steps) {
    const li = doc.createElement('li');
    li.textContent = step;
    card.querySelector('ol').append(li);
  }
  put('.input', json(row.input));
  put('.expected', json(row.expected));
  const form = card.querySelector('form');
  if (row.proposal) {
    const source = doc.createElement('pre');
    source.textContent = '出典\n' + evidence(row);
    form.before(source);
    if (row.proposal.reason) {
      const reason = doc.createElement('p');
      reason.className = 'review';
      reason.textContent = '未確認：' + row.proposal.reason;
      form.before(reason);
    }
  }
  if (blocked(row)) {
    form.replaceWith('未確認の条件があります。資料を補って候補を再作成してください。');
  } else if (row.needsReview) {
    const warning = doc.createElement('p');
    warning.className = 'review';
    warning.textContent =
      '検証条件が変わりました。過去の判定は履歴のみ有効です。ケースを再生成してください。';
    form.replaceWith(warning);
  } else
    bind(form, 'record', () => ({ caseId: row.id, actual: parse(form.elements.actual, '実測値') }));
  history(card.querySelector('.runs'), row.runs);
  const runs = card.querySelector('.runs-fold');
  const failed = row.runs.filter((run) => run.status === 'failed').length;
  runs.querySelector('.fold-count').textContent = row.runs.length + '件';
  runs.querySelector('.fold-note').textContent = failed ? '失敗 ' + failed + '件' : '';
  folds(runs, row.id + ' runs', true);
  return folds(card, row.id);
}

export async function start(doc, request) {
  const get = (id) => doc.getElementById(id);
  const workspace = get('workspace');
  const status = get('status');
  const reload = get('reload');
  const nav = get('app-nav').dataset;
  bindFold(get('cases-fold'), 'testing-cases');
  bindCandidates(doc);
  const folds = entryFolds();
  function summarizeCases(rows) {
    const size = (key) => rows.filter((row) => state(row) === key).length;
    const unsure = rows.filter(blocked).length;
    get('cases-count').textContent = rows.length + '件';
    get('cases-note').textContent = ['failed', 'review']
      .filter(size)
      .map((key) => labels[key] + ' ' + size(key) + '件')
      .concat(unsure ? '条件が未確認 ' + unsure + '件' : [])
      .join('・');
  }
  const projectsNow = () => request('/api/projects', { cache: 'no-store' });
  let revision = 0;
  const editors = new Map();
  const drafts = new Map();
  let draftProject;
  let pendingWrite;
  let unknownProject;
  let resyncRequested = false;
  function confirmed(current, expected = current.activeProjectId) {
    if (nav.projectState !== 'ready') {
      clear('作業プロジェクトを確認できるまで操作を停止します。');
      return false;
    }
    if (current.activeProjectId !== expected || nav.activeProjectId !== (expected ?? '')) {
      clear('作業プロジェクトが変わりました。選択を確認して再読み込みしてください。');
      // 共通ナビが同期的に状態を通知しても、照合が完了するまで再要求しない。
      if (!resyncRequested) {
        resyncRequested = true;
        doc.dispatchEvent(new doc.defaultView.Event('ach:project-resync'));
      }
      return false;
    }
    return true;
  }
  function clear(message, preserve = false) {
    revision++;
    // loading と ready が連続しても、最初に退避した未送信値だけを引き継ぐ。
    if (!preserve || (nav.projectState === 'ready' && nav.activeProjectId !== draftProject)) {
      drafts.clear();
    } else {
      for (const [key, field] of editors) {
        if (field.value) drafts.set(key, field.value);
      }
    }
    editors.clear();
    for (const key of ['projectId', 'planId', 'taskId', 'invalidSelection'])
      delete workspace.dataset[key];
    workspace.hidden = true;
    workspace.inert = true;
    get('project').textContent = '';
    get('cases').replaceChildren();
    get('cases-count').textContent = get('cases-note').textContent = '';
    get('counts').replaceChildren();
    resetProposals(doc);
    configure(doc, [], []);
    get('projects').hidden = true;
    reload.disabled = false;
    status.textContent = message;
  }
  function load(saved, preserve = false) {
    workspace.selectionReady = loadWorkspace(saved, preserve);
    return workspace.selectionReady;
  }
  async function loadWorkspace(saved, preserve) {
    clear('読み込み中…', preserve);
    if (nav.projectState !== 'ready') {
      status.textContent =
        nav.projectState === 'error'
          ? 'プロジェクトを確認できません。ページ全体を再読み込みしてください。'
          : '作業プロジェクトを確認中…';
      reload.disabled = true;
      return;
    }
    const version = revision;
    try {
      // 復帰後の再取得が実測値の保存を追い越さないようにする。
      if (pendingWrite) {
        reload.disabled = true;
        status.textContent = '保存中…';
        await pendingWrite;
        if (version !== revision) return;
        reload.disabled = false;
      }
      if (unknownProject && unknownProject === nav.activeProjectId) {
        clear('保存結果を確認できません。再読み込みして一覧と履歴を確認してください。');
        return;
      }
      const current = await projectsNow();
      if (version !== revision || !confirmed(current)) return;
      const { projects, activeProjectId } = current;
      const project = projects.find((p) => p.id === activeProjectId);
      if (!project) {
        drafts.clear();
        resyncRequested = false;
        status.textContent = '作業中のプロジェクトがありません。';
        get('projects').href = '/projects' + location.hash;
        get('projects').hidden = false;
        return;
      }
      const projectId = project.id;
      const target = new URLSearchParams(doc.defaultView.location.search);
      const query = '?projectId=' + encodeURIComponent(projectId);
      const planId = target.get('planId');
      const taskId = target.get('taskId');
      function invalid() {
        clear('リンク先の案件・計画・タスクを確認してください。');
        workspace.dataset.invalidSelection = 'true';
      }
      if (['projectId', 'planId', 'taskId'].some(key => target.getAll(key).length > 1 ||
          (target.has(key) && !target.get(key))) ||
          (target.has('projectId') && target.get('projectId') !== projectId)) return invalid();
      // 案件内に実在し、指定された計画に属するタスクだけを次の工程に渡す。
      if (planId || taskId) {
        const [design, implementation] = await Promise.all([
          planId && request('/api/design' + query, { cache: 'no-store' }),
          taskId && request('/api/implementation', { cache: 'no-store' }),
        ]);
        if (version !== revision) return;
        if ((planId && !design.plans.some(p => p.id === planId)) ||
            (taskId && (implementation.projectId !== projectId ||
              !implementation.tasks.some(t => t.id === taskId && (!planId || t.planId === planId)))))
          return invalid();
      }
      const [testing, inspection] = await Promise.all([
        request('/api/testing' + query),
        request('/api/inspection' + query),
      ]);
      if (version !== revision) return;
      if (testing.projectId !== projectId || inspection.projectId !== projectId) throw new Error();
      const latest = await projectsNow();
      if (version !== revision || !confirmed(latest, projectId)) return;
      resyncRequested = false;
      const rows = testing.cases;
      const caseId = target.get('caseId');
      if (
        target.has('caseId') &&
        (target.getAll('caseId').length !== 1 ||
          target.get('projectId') !== projectId ||
          !rows.some((row) => row.id === caseId))
      )
        return invalid();
      let busy = false;
      function bind(form, action, data) {
        form.onsubmit = async (event) => {
          event.preventDefault();
          if (busy || revision !== version || workspace.inert || form.hidden) return;
          let body, payload;
          try {
            payload = data();
            body = JSON.stringify({ projectId, ...payload });
            if (new TextEncoder().encode(body).length > 16 * 1024 * 1024)
              throw new Error('送信内容が16 MiBを超えています。短くしてください。');
          } catch (error) {
            form.querySelector('[role=alert]').textContent = error.message;
            return;
          }
          busy = true;
          workspace.inert = true;
          reload.disabled = true;
          status.textContent = '送信先を確認中…';
          let beforeSave;
          try {
            beforeSave = await projectsNow();
          } catch {
            if (version === revision)
              clear('送信先を確認できなかったため未送信です。再読み込みしてください。');
            return;
          }
          if (version !== revision || !confirmed(beforeSave, projectId)) return;
          // 照合中のタブ復帰では入力を引き継ぎ、POST 開始後は復元対象から外す。
          editors.clear();
          status.textContent = '保存中…';
          try {
            pendingWrite = request('/api/testing/' + action, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body,
            }).catch((error) => {
              if (error.status !== 409) unknownProject = projectId;
              return { error };
            });
            const result = await pendingWrite;
            pendingWrite = undefined;
            if (version !== revision) return;
            if (result.error) throw result.error;
            form.dispatchEvent(new doc.defaultView.Event('ach:saved', { bubbles: true }));
            if (result.cases && doc.body.dataset.view === 'test')
              doc.dispatchEvent(new doc.defaultView.CustomEvent('ach:workflow', {detail:'record'}));
            await load({
              projectId,
              id: result.cases?.[0].id ?? payload.caseId,
              message: result.cases
                ? result.cases.length + (action === 'register' ? '件を確認しました（登録済みを含む）。' : '件生成しました。')
                : '実測値を記録しました。判定：' + labels[result.status],
            });
          } catch (error) {
            if (version === revision)
              clear(
                error.status === 409
                  ? error.message + ' 再読み込みしてください。'
                  : '保存結果を確認できません。再読み込みして一覧と履歴を確認してください。',
              );
          }
        };
      }
      get('project').textContent = project.name + ' · ' + projectId;
      bind(configure(doc, project.records, inspection.checklists), 'generate', () =>
        generation(get('generate')),
      );
      setupProposals(doc, project.records, testing.proposalsEnabled, request, projectId, () => version === revision, bind);
      get('builder').open = doc.body.dataset.view === 'test' || !rows.length;
      for (const [key, label] of Object.entries(labels)) {
        const count = doc.createElement('span');
        count.className = key;
        count.textContent = label + ' ' + rows.filter((row) => state(row) === key).length;
        get('counts').append(count);
      }
      summarizeCases(rows);
      if (!rows.length)
        get('cases').textContent = 'ケースがありません。テスト設計から生成してください。';
      let focus;
      let restored = false;
      for (const row of [...rows].reverse()) {
        const card = renderCase(doc, row, bind, folds);
        get('cases').append(card);
        const field = card.querySelector('[name=actual]');
        if (field) {
          // 旧形式には conditionsHash がない。実際の条件も照合し、判定と履歴だけは除く。
          const key = JSON.stringify([projectId, { ...row, status: undefined, runs: undefined }]);
          editors.set(key, field);
          if (drafts.has(key)) {
            field.value = drafts.get(key);
            card.open = get('cases-fold').open = true;
            restored = true;
          }
        }
        if (saved ? saved.projectId === projectId && saved.id === row.id : caseId === row.id) {
          card.open = get('cases-fold').open = true;
          focus = card.querySelector('summary');
        }
      }
      drafts.clear();
      draftProject = projectId;
      workspace.dataset.projectId = projectId;
      if (planId) workspace.dataset.planId = planId;
      if (taskId) workspace.dataset.taskId = taskId;
      workspace.inert = false;
      workspace.hidden = false;
      status.textContent = saved?.projectId === projectId ? saved.message : '';
      if (restored)
        status.textContent =
          '未送信の実測値を復元しました。内容を確認して「実測値を記録」を押してください。';
      focus?.focus();
    } catch {
      if (version === revision)
        clear(
          (saved ? '保存しました。' : '') +
            '読み込めませんでした。サーバーが表示した URL と接続を確認して再読み込みしてください。',
        );
    }
  }
  reload.onclick = () => {
    resyncRequested = false;
    unknownProject = undefined;
    return load();
  };
  function resume() {
    return load(undefined, nav.projectState === 'loading' || nav.projectState === 'ready');
  }
  doc.addEventListener('ach:project-state', resume);
  doc.defaultView.addEventListener('focus', resume);
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible') resume();
  });
  doc.defaultView.addEventListener('pageshow', (event) => {
    if (event.persisted) resume();
  });
  await load();
}

if (typeof document !== 'undefined') start(document, api);
