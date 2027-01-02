import { mountAttachments, renderMarkdown } from '/shared/attachments.js';
import { buttonRow, showGeneration } from '/static/utils/dom.js';
import { api } from '/static/api/client.js';
import { bindFold, createFold, savedFold } from '/static/shared/fold.js';
import { mountImpact } from '/static/pages/design/spec-change.js';
import { mountNonfunctional } from '/static/pages/design/nonfunctional.js';

const $ = (id) => document.getElementById(id);
const types = new Map([...$('type').options].map((o) => [o.value, o.text]));
let documents = [],
  plans = [],
  editing,
  planning = new URLSearchParams(location.search).get('view') === 'plans',
  steps = [],
  busy = false;

// 資料と計画は同じ欄を切り替えて使うため、開閉は別々に残す。
const foldName = () => 'design-' + (planning ? 'plans' : 'documents');
bindFold($('list-fold'), foldName);
bindFold($('choices-fold'), 'design-sources');
bindFold($('steps-fold'), 'design-steps');
// 閉じた中に未入力の工程名があると、ブラウザーが入力欄を示せない。
$('steps-fold').addEventListener('invalid', () => ($('steps-fold').open = true), true);

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function check(text, checked, change) {
  const label = element('label', text);
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.onchange = () => change(input.checked);
  label.prepend(input);
  return label;
}

function describe(id) {
  const doc = documents.find((d) => d.id === id);
  return doc ? doc.title + '（' + id + '）' : id;
}

function references(ids) {
  return ids.map(describe).join('、') || 'なし';
}

function selected() {
  return [...$('choices').querySelectorAll(':checked')].map((input) => input.value);
}

function showSpecs() {
  $('choices-count').textContent =
    selected().length + ' / ' + $('choices').querySelectorAll('input').length + '件を選択';
  const ids = selected().flatMap((id) => documents.find((d) => d.id === id).specIds);
  $('specs').textContent =
    !planning && $('type').value === 'SPEC' ? '' : '関連仕様　' + references([...new Set(ids)]);
}

function renderSources() {
  const type = planning ? 'PLAN' : $('type').value;
  $('sources').hidden = type === 'SPEC';
  $('generation-hint').hidden = type !== 'SPEC';
  $('hint').textContent = planning
    ? '仕様に関連付けた資料を1件以上選択してください。'
    : type === 'DESIGN'
      ? '元の仕様書を選択してください（任意）。'
      : '仕様書または仕様に関連付けた設計書を1件以上選択してください。';
  const choices = documents.filter(
    (d) =>
      d.specIds.length &&
      (planning || d.type === 'SPEC' || (type !== 'DESIGN' && d.type === 'DESIGN')),
  );
  $('choices').replaceChildren(
    ...choices.map((d) => {
      const label = check(
        types.get(d.type) + ' ・ ' + describe(d.id),
        editing?.sourceIds.includes(d.id) ?? false,
        showSpecs,
      );
      label.firstChild.value = d.id;
      return label;
    }),
  );
  if (!choices.length)
    $('choices').textContent = '選べる資料がありません。まず仕様書を登録してください。';
  showSpecs();
}

// 編集中は工程そのものを参照し、送信時だけ1始まりの番号に変換する。
function newStep() {
  return { title: '', dependencies: new Set() };
}

function summarizeSteps() {
  const blank = steps.filter((step) => !step.title.trim()).length;
  $('steps-count').textContent = steps.length + '工程';
  $('steps-note').textContent = blank ? '工程名が未入力 ' + blank + '件' : '';
}
function renderSteps(focus) {
  summarizeSteps();
  $('steps').replaceChildren(
    ...steps.map((step, i) => {
      const field = document.createElement('fieldset');
      const label = element('label', '工程名 ' + (i + 1));
      const input = document.createElement('input');
      input.required = true;
      input.value = step.title;
      input.oninput = () => {
        step.title = input.value;
        summarizeSteps();
        for (const span of $('steps').querySelectorAll('[data-index="' + i + '"]'))
          span.textContent = step.title;
      };
      label.append(input);
      field.append(element('legend', '工程 ' + (i + 1)), label);
      if (i) field.append(element('strong', '依存先'));
      steps.slice(0, i).forEach((other, j) => {
        const choice = check('工程 ' + (j + 1) + '　', step.dependencies.has(other), (checked) => {
          if (checked) step.dependencies.add(other);
          else step.dependencies.delete(other);
        });
        const name = element('span', other.title);
        name.dataset.index = j;
        choice.append(name);
        field.append(choice);
      });
      const actions = element('div', '');
      actions.className = 'actions';
      function action(text, disabled, run) {
        const b = element('button', text);
        b.type = 'button';
        b.disabled = disabled;
        b.onclick = run;
        actions.append(b);
      }
      function move(j) {
        steps.splice(i, 1);
        steps.splice(j, 0, step);
        renderSteps(j);
      }
      action('上へ', i === 0 || step.dependencies.has(steps[i - 1]), () => move(i - 1));
      action('下へ', i === steps.length - 1 || steps[i + 1]?.dependencies.has(step), () =>
        move(i + 1),
      );
      action(
        '工程を削除',
        steps.length === 1 || steps.some((s) => s.dependencies.has(step)),
        () => {
          steps.splice(i, 1);
          renderSteps(Math.min(i, steps.length - 1));
        },
      );
      field.append(actions);
      return field;
    }),
  );
  if (focus === undefined) return;
  $('steps-fold').open = true;
  $('steps').children[focus].querySelector('input').focus();
}

function showPlan(plan) {
  const list = document.createElement('ol');
  for (const step of plan.steps) {
    const row = document.createElement('li');
    row.append(element('strong', step.title), element('p', step.id));
    const dependencies = step.dependsOn.map((id) => {
      const index = plan.steps.findIndex((s) => s.id === id);
      return index < 0 ? id : '工程 ' + (index + 1) + '　' + plan.steps[index].title;
    });
    row.append(element('small', '依存先　' + (dependencies.join('、') || 'なし')));
    list.append(row);
  }
  const fold = createFold('design-plan-steps', '工程と依存関係');
  fold.count.textContent = plan.steps.length + '工程';
  fold.element.append(list);
  $('detail').replaceChildren(
    element('p', '出典　' + references(plan.sourceIds)),
    element('p', '関連仕様　' + references(plan.specIds)),
    fold.element,
  );
}

let dispose, recovery;
function manageOrphans() {
  recovery?.();
  if (!$('recovery').open || !matchesNav()) return;
  recovery = mountAttachments($('orphan-files'), {
    projectId: target,
    kind: $('recovery-kind').value,
    orphan: true,
  });
}
$('recovery').ontoggle = manageOrphans;
$('recovery-kind').onchange = manageOrphans;
let checkDraft;
import('/static/shared/draft-check.js')
  .then(({ mountCheck }) => {
    checkDraft = mountCheck(
      $('body-label'),
      () => target,
      () => !planning && ['SPEC', 'DESIGN'].includes($('type').value),
      () => ({
        kind: $('type').value,
        title: $('title').value,
        content: $('content').value,
        sourceIds: $('type').value === 'DESIGN' ? selected() : [],
      }),
      $('content'),
    );
    checkDraft.undo.open(planning ? null : editing);
  })
  .catch(() => {});

function bindAttachments() {
  checkDraft?.reset();
  checkDraft?.undo.open(planning ? null : editing);
  dispose?.();
  $('preview').hidden = planning;
  $('preview').open = false;
  $('markdown').replaceChildren();
  if (planning || $('type').value !== 'SPEC') return;
  dispose = mountAttachments($('attachments'), {
    projectId: target,
    kind: 'spec',
    ownerId: editing?.id,
    onImport: ({ text }) => {
      if (busy || !matchesNav() || $('workspace').hidden)
        throw new Error('作業対象を再確認してください。');
      checkDraft?.reset();
      checkDraft?.undo.clear();
      $('content').value = text;
      $('preview').open = false;
      $('content').focus();
    },
  });
}
$('preview').ontoggle = () => {
  if ($('preview').open) renderMarkdown($('markdown'), $('content').value);
};
$('content').oninput = () => {
  $('preview').open = false;
};

function openItem(item, focus = true) {
  editing = item;
  mountImpact($('spec-change'), planning ? null : item, target, api, matchesNav);
  $('error').textContent = $('status').textContent = '';
  $('heading').textContent = planning
    ? (item?.title ?? '実装計画の作成')
    : item
      ? '資料の編集'
      : '資料の作成';
  $('identity').textContent = item?.id ?? '';
  $('documents').setAttribute('aria-pressed', String(!planning));
  $('plans').setAttribute('aria-pressed', String(planning));
  $('add').textContent = planning ? '＋ 計画を作成' : '＋ 資料を作成';
  const items = planning ? plans : documents;
  const name = foldName();
  if ($('list-fold').dataset.name !== name) {
    $('list-fold').dataset.name = name;
    $('list-fold').open = savedFold(name);
  }
  $('list-name').textContent = planning ? '実装計画' : '設計資料';
  $('list-count').textContent = items.length + '件';
  $('list-note').textContent = item ? '表示中 ' + item.title : '';
  $('list').replaceChildren(
    ...items.map((entry, index) => {
      const button = element('button', entry.title);
      const type = planning ? entry.steps.length + ' 工程' : types.get(entry.type);
      button.setAttribute('aria-current', String(entry === item));
      button.onclick = () => openItem(entry);
      return buttonRow(button, 'entry-detail-' + index, element('small', type + ' ・ ' + entry.id));
    }),
  );
  if (!items.length)
    $('list').textContent = planning ? '計画はまだありません。' : '資料はまだありません。';
  $('editor').hidden = planning && !!item;
  $('detail').hidden = !$('editor').hidden;
  if (planning && item) showPlan(item);
  else {
    $('kind').hidden = $('body-label').hidden = planning;
    $('type').disabled = !!item;
    $('type').value = item?.type ?? 'SPEC';
    $('title').value = item?.title ?? '';
    $('content').disabled = planning;
    $('content').value = item?.content ?? '';
    $('planner').hidden = !planning;
    steps = planning ? [newStep()] : [];
    renderSteps();
    renderSources();
    $('remove').hidden = !item;
    $('save').textContent = planning ? '計画を登録' : item ? '変更を保存' : '資料を登録';
  }
  bindAttachments();
  if (focus) $('heading').focus();
}

function payload() {
  const title = $('title').value.trim();
  const sourceIds = selected();
  if (!title) throw new Error('タイトルを入力してください。');
  if ((planning || !['SPEC', 'DESIGN'].includes($('type').value)) && !sourceIds.length) {
    $('choices-fold').open = true;
    throw new Error('出典を選択してください。');
  }
  if (planning) {
    if (steps.some((s) => !s.title.trim())) {
      $('steps-fold').open = true;
      throw new Error('工程名を入力してください。');
    }
    return {
      action: 'plan',
      title,
      sourceIds,
      steps: steps.map((s) => ({
        title: s.title.trim(),
        dependsOn: steps.flatMap((other, i) => (s.dependencies.has(other) ? [i + 1] : [])),
      })),
    };
  }
  const content = $('content').value;
  if (!content.trim()) throw new Error('本文を入力してください。');
  if (!editing) return { action: 'create', type: $('type').value, title, content, sourceIds };
  const changes = { action: 'update', id: editing.id };
  if (title !== editing.title) changes.title = title;
  if (content !== editing.content.replace(/\r\n?/g, '\n')) changes.content = content;
  if (
    sourceIds.length !== editing.sourceIds.length ||
    sourceIds.some((id) => !editing.sourceIds.includes(id))
  )
    changes.sourceIds = sourceIds;
  return changes;
}

const nav = $('app-nav').dataset;
const changed = '作業中のプロジェクトが変わりました。再読み込みしてください。';
let target;
let stopped = false;
let revision = 0;
let loaded = false;

function stop(message) {
  if (stopped) return;
  stopped = true;
  recovery?.();
  dispose?.();
  $('project').textContent = '';
  $('workspace').hidden = true;
  $('status').textContent = message;
  $('reload').hidden = false;
  $('projects').hidden = false;
  $('status').focus();
}

function matchesNav(version = revision) {
  return (
    !stopped &&
    version === revision &&
    nav.projectState === 'ready' &&
    nav.activeProjectId === target
  );
}

// 表示開始時の対象を固定し、切替で停止した画面には以後どの応答も反映しない。
async function verifyProject(version = revision) {
  if (!matchesNav(version)) return false;
  try {
    const { projects, activeProjectId } = await api('/api/projects', { cache: 'no-store' });
    if (!matchesNav(version)) return false;
    if ((activeProjectId ?? '') !== target) {
      stop(changed);
      document.dispatchEvent(new document.defaultView.Event('ach:project-resync'));
      return false;
    }
    const current = projects.find((p) => p.id === target);
    if (!current)
      stop(target ? 'プロジェクトを確認できません。' : 'プロジェクトを選択してください。');
    return current;
  } catch {
    if (matchesNav(version)) stop('プロジェクトを確認できません。再読み込みしてください。');
    return false;
  }
}

async function save(remove = false) {
  if (busy || $('workspace').hidden || !matchesNav()) return;
  let data;
  try {
    data = remove ? { action: 'delete', id: editing.id } : payload();
  } catch (error) {
    $('error').textContent = error.message;
    $('error').focus();
    return;
  }
  const request = { projectId: target, ...data };
  const undo = !planning && !remove ? checkDraft?.undo.fields() : undefined;
  const body = JSON.stringify({ ...request, ...undo });
  const extra = data.action === 'update' ? JSON.stringify({ id: data.id }).length - 1 : 0;
  const limit = 16 * 1024 * 1024 + extra;
  if (new TextEncoder().encode(body).length > limit) {
    $('error').textContent = undo?.draftUndo
      ? '取消記録を含む保存上限を超えました。保存を中止しました。下書きを控えるか、反映を元に戻してください。'
      : '送信内容が' + limit + 'バイトを超えます。入力を短くしてください。';
    $('error').focus();
    return;
  }
  busy = true;
  $('workspace').inert = true;
  $('error').textContent = '';
  $('status').textContent = '保存中…';
  try {
    if (!(await verifyProject()) || !matchesNav()) return;
    const query = new URLSearchParams({ expectedProjectId: target });
    const result = await api('/api/design?' + query, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(data.action === 'create' && data.type === 'SPEC'
          ? { 'X-Registration-Id': globalThis.crypto.randomUUID() }
          : {}),
      },
      body,
    });
    if (!(await verifyProject()) || !matchesNav()) return;
    if (result.taskGeneration) {
      const latest = await api('/api/design?' + new URLSearchParams({ projectId: target }), {
        cache: 'no-store',
      });
      if (!(await verifyProject()) || !matchesNav()) return;
      ({ documents, plans } = latest);
    } else if (planning) plans.push(result);
    else if (remove) documents = documents.filter((d) => d !== editing);
    else if (editing) documents[documents.indexOf(editing)] = result;
    else documents.push(result);
    openItem(
      remove
        ? undefined
        : result.taskGeneration
          ? documents.find((d) => d.id === result.id)
          : result,
      false,
    );
    $('status').textContent = remove ? '資料を削除しました。' : '保存しました。';
    $('editor').dispatchEvent(new document.defaultView.Event('ach:saved', { bubbles: true }));
    showGeneration($('status'), result.taskGeneration, target);
    $('status').focus();
  } catch (error) {
    if (!(await verifyProject()) || !matchesNav()) return;
    if (error.status === 409 && error.message === changed) {
      stop(error.message);
      return;
    }
    if (![400, 409, 413].includes(error.status)) {
      stop('保存結果を確認できません。再読み込みして登録状況を確認してください。');
      return;
    }
    $('status').textContent = '';
    $('error').textContent = error.message;
  } finally {
    busy = false;
    $('workspace').inert = false;
    if ($('error').textContent) $('error').focus();
  }
}

$('projects').href = '/projects' + location.hash;
$('reload').onclick = () => location.reload();
$('add').onclick = () => openItem();
$('documents').onclick = () => {
  planning = false;
  openItem(documents[0]);
};
$('plans').onclick = () => {
  planning = true;
  openItem(plans[0]);
};
$('type').onchange = () => {
  renderSources();
  bindAttachments();
};
$('append').onclick = () => {
  steps.push(newStep());
  renderSteps(steps.length - 1);
};
$('editor').onsubmit = (event) => {
  event.preventDefault();
  save();
};
$('remove').onclick = () => {
  if (editing && confirm('「' + editing.title + '」を削除しますか？')) save(true);
};

async function load(version) {
  try {
    const project = await verifyProject(version);
    if (!project || !matchesNav(version)) return;
    if (!loaded) {
      const data = await api('/api/design?' + new URLSearchParams({ projectId: target }), {
        cache: 'no-store',
      });
      if (!(await verifyProject(version)) || !matchesNav(version)) return;
      ({ documents, plans } = data);
      openItem(planning ? plans[0] : documents[0], false);
      loaded = true;
      checkDraft?.refresh();
      if (new URLSearchParams(location.search).get('view') === 'nonfunctional')
        mountNonfunctional($('nonfunctional'), target, api, verifyProject);
    }
    $('project').textContent = project.name;
    $('workspace').hidden = false;
  } catch {
    if (!matchesNav(version)) return;
    stop(
      location.hash
        ? '読み込みに失敗しました。接続を確認してください。'
        : 'サーバーが表示したURLを末尾までコピーして開いてください。',
    );
  }
}
function syncNavigation() {
  if (stopped) return;
  // 同じ作業対象への復帰時は、確認が終わるまで入力を隠して保持する。
  revision++;
  $('workspace').hidden = true;
  if (busy) {
    stop('保存結果を確認できません。再読み込みして登録状況を確認してください。');
    return;
  }
  if (nav.projectState === 'loading') return;
  if (nav.projectState !== 'ready') {
    stop(
      location.hash
        ? '作業対象を確認できません。再読み込みしてください。'
        : 'サーバーが表示したURLを末尾までコピーして開いてください。',
    );
    return;
  }
  target ??= nav.activeProjectId;
  if (!matchesNav()) return stop(changed);
  load(revision);
}
function resume() {
  if (!$('workspace').hidden) syncNavigation();
}
document.addEventListener('ach:project-state', syncNavigation);
document.defaultView.addEventListener('focus', resume);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) resume();
});
document.defaultView.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});
syncNavigation();
