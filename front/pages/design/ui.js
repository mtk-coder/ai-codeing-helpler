import { mountAttachments, renderMarkdown } from '/shared/attachments.js';
import { buttonRow, showGeneration } from '/static/utils/dom.js';
import { api } from '/static/api/client.js';
import { bindFold, createFold, savedFold } from '/static/shared/fold.js';
import { mountImpact } from '/static/pages/design/spec-change.js';
import { mountVersions } from '/static/pages/design/versions.js';
import { mountBaselines } from '/static/pages/design/baselines.js';
import { mountNonfunctional } from '/static/pages/design/nonfunctional.js';
import { badges, mountDesignCheck, tell } from '/static/pages/design/design-check.js';

const $ = (id) => document.getElementById(id);
const types = new Map([...$('type').options].map((o) => [o.value, o.text]));
let documents = [],
  plans = [],
  designChecks,
  changeRequests = [],
  signer,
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

const checkOf = (item) => designChecks?.designs[item?.id];

function showCheck() {
  mountDesignCheck($('design-check'), planning ? null : checkOf(editing), {
    openSpec,
    confirm: confirmDesign,
    signer,
  });
}

function edited() {
  try {
    return Object.keys(payload()).length > 2;
  } catch {
    return true;
  }
}

// 変更内容は仕様書の既存の差分表示で確かめ、見ていた設計書へ戻れるようにする。
function openSpec({ id, changed, confirmed }) {
  const design = editing.id;
  const spec = documents.find((d) => d.id === id);
  if (edited() && !confirm('保存していない入力は失われます。仕様書を開きますか？')) return;
  const back = () => openItem(documents.find((d) => d.id === design));
  const base = confirmed?.kept ? confirmed : undefined;
  openItem(spec, false, { analyze: changed || !!base, base, back });
  $('spec-change').querySelector('summary').focus();
}

async function confirmDesign({ version, specs }) {
  if (busy || $('workspace').hidden || !matchesNav()) return;
  const panel = $('design-check');
  // 確認するのは保存済みの内容。入力中の変更を見直した結果として記録しない。
  if (edited())
    return tell(
      panel,
      '保存していない入力があります。先に「変更を保存」を押してから確認済みにしてください。',
    );
  busy = true;
  $('workspace').inert = true;
  let message;
  try {
    if (!(await verifyProject()) || !matchesNav()) return;
    const result = await api('/api/design?' + new URLSearchParams({ expectedProjectId: target }), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: target,
        action: 'confirmSpecs',
        id: editing.id,
        version,
        specs: Object.fromEntries(specs.map((spec) => [spec.id, spec.version])),
      }),
    });
    if (!matchesNav()) return;
    ({ designChecks } = result);
    showCheck();
    renderList();
    message = '現在の仕様書で確認済みとして記録しました。';
  } catch (error) {
    if (!matchesNav()) return;
    message = error.status
      ? error.message
      : '記録の結果を確認できません。再読み込みして状態を確認してください。';
  } finally {
    busy = false;
    $('workspace').inert = false;
  }
  tell(panel, message);
}

// 本文の変更を残す変更要求。採用したもののうち、この仕様書を対象にするものだけを選べる。
// 選ばなくても保存できる。requested は、変更要求の画面から指定されたもの。
let requested = new URLSearchParams(location.search).get('changeRequest');
let openedId;
const offered = () =>
  planning || editing?.type !== 'SPEC'
    ? []
    : changeRequests.filter((row) => row.specIds.includes(editing.id));
const requestUrl = (id) =>
  '/ledger?' + new URLSearchParams({ view: 'requests', request: id }) + location.hash;
function requestLink(id, text) {
  const link = element('a', text);
  link.href = requestUrl(id);
  return link;
}
function showRequests() {
  const id = requested;
  const box = $('change-request');
  box.replaceChildren();
  const rows = offered();
  const found = rows.find((row) => row.id === id);
  if (id && !found && editing && !planning)
    box.append(
      element(
        'p',
        '指定された変更要求は、採用した状態ではないか、この仕様書を対象にしていません。変更要求に残さずに保存できます。',
      ),
      requestLink(id, '変更要求を確かめる'),
    );
  if (!rows.length) return;
  const label = element('label', '本文の変更を残す変更要求（任意）');
  const select = document.createElement('select');
  select.id = 'request';
  for (const [value, text] of [
    ['', '残さない'],
    ...rows.map((row) => [row.id, 'CR-' + row.number + '　' + row.title]),
  ]) {
    const option = element('option', text);
    option.value = value;
    select.append(option);
  }
  select.value = found ? found.id : '';
  select.onchange = () => (requested = select.value || null);
  label.append(select);
  box.append(
    label,
    element('small', '選んで本文を変えると、直す前と直した後の版を変更要求に残します。'),
  );
}
const linkedRequest = () => $('request')?.value || null;

// 別の画面で仕様書か変更要求が変わり、保存できなかったとき。入力した欄だけを残して最新にする。
async function catchUp() {
  if (busy || !matchesNav()) return;
  busy = true;
  $('workspace').inert = true;
  const old = editing;
  let latest, failed;
  try {
    latest = await api('/api/design?' + new URLSearchParams({ projectId: target }), {
      cache: 'no-store',
    });
  } catch (error) {
    failed = error.message;
  } finally {
    busy = false;
    $('workspace').inert = false;
  }
  if (!matchesNav()) return;
  const now = latest?.documents.find((doc) => doc.id === old.id);
  if (!now) {
    $('error').textContent = failed
      ? '最新の内容を読み込めませんでした。入力は残しています。' + failed
      : 'この仕様書は、別の画面で削除されました。入力を写してから、一覧を選び直してください。';
    if (failed) $('error').append(' ', catchUpButton());
    return $('error').focus();
  }
  const title = $('title').value;
  const content = $('content').value;
  const kept = {
    title: title.trim() !== old.title,
    content: content !== old.content.replace(/\r\n?/g, '\n'),
  };
  const moved = now.content !== old.content;
  ({ documents, plans, designChecks, signer, changeRequests = [] } = latest);
  openItem(now, false);
  if (kept.title) $('title').value = title;
  if (kept.content) $('content').value = content;
  const notes = ['最新の仕様書を読み込みました。'];
  if (kept.title || kept.content) notes.push('変えた欄の入力は残しています。');
  if (moved && kept.content)
    notes.push(
      '本文は別の画面でも変わりました。このまま保存すると、入力した本文に置き換わります。下の「過去の版」で、別の画面の変更を確かめてください。',
    );
  $('error').textContent = notes.join('');
  $('error').focus();
}
function catchUpButton() {
  const button = element('button', '入力を残して最新の仕様書を読み込む');
  button.type = 'button';
  button.onclick = catchUp;
  return button;
}

// 一覧から選んだ資料を URL に残し、再読み込みで同じ資料を開く。画面を開いただけでは加えない。
function keepAddress(item) {
  const url = new URL(location.href);
  // 変更要求の指定は、開いた仕様書だけに使う。
  if (openedId !== undefined && openedId !== (item?.id ?? null)) {
    requested = null;
    url.searchParams.delete('changeRequest');
  }
  openedId = item?.id ?? null;
  if (!loaded && !url.searchParams.has('document')) return;
  url.searchParams.delete('base');
  if (planning || !item) url.searchParams.delete('document');
  else url.searchParams.set('document', item.id);
  const { history } = document.defaultView;
  history.replaceState(history.state, '', url);
}

function renderList() {
  const items = planning ? plans : documents;
  $('list').replaceChildren(
    ...items.map((entry, index) => {
      const button = element('button', entry.title);
      const type = planning ? entry.steps.length + ' 工程' : types.get(entry.type);
      const detail = element('small', type + ' ・ ' + entry.id);
      const state = planning ? '' : badges[checkOf(entry)?.state];
      const badge = element('small', state ?? '');
      if (state === badges.stale) badge.className = 'attention';
      button.setAttribute('aria-current', String(entry === editing));
      button.onclick = () => openItem(entry);
      return buttonRow(button, 'entry-detail-' + index, detail, ...(state ? [badge] : []));
    }),
  );
  if (!items.length)
    $('list').textContent = planning ? '計画はまだありません。' : '資料はまだありません。';
}

function openItem(item, focus = true, from = undefined) {
  editing = item;
  keepAddress(item);
  showCheck();
  const shown = planning ? null : item;
  const setBases = mountImpact($('spec-change'), shown, target, api, matchesNav, from);
  mountVersions($('versions'), shown, {
    projectId: target,
    api,
    current: matchesNav,
    onRows: setBases,
    // 消した版で確認した設計書があれば、差の示し方も変わる。
    onErased: (result) => {
      ({ designChecks } = result);
      renderList();
    },
  });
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
  renderList();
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
  showRequests();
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
  // 出典にした仕様書は、画面に表示していた版で確認したものとして記録する。
  const specVersions = Object.fromEntries(sourceIds.map((id) => [id, designChecks?.specs[id]]));
  const shown = $('type').value === 'DESIGN' && sourceIds.length ? { specVersions } : {};
  if (!editing)
    return { action: 'create', type: $('type').value, title, content, sourceIds, ...shown };
  const changes = { action: 'update', id: editing.id };
  if (title !== editing.title) changes.title = title;
  if (content !== editing.content.replace(/\r\n?/g, '\n')) {
    changes.content = content;
    // 直す前の版は、画面に表示していた版で照合する。
    const id = linkedRequest();
    if (id) changes.changeRequest = { id, seen: designChecks?.specs[editing.id] };
  }
  if (
    sourceIds.length !== editing.sourceIds.length ||
    sourceIds.some((id) => !editing.sourceIds.includes(id))
  )
    Object.assign(changes, { sourceIds }, shown);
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
    const chosen = remove ? null : linkedRequest();
    // 仕様書か設計書を保存すると、確認の状態も変わる。
    const tracked = !planning && !remove && ['SPEC', 'DESIGN'].includes(result.type);
    if (result.taskGeneration || tracked) {
      const latest = await api('/api/design?' + new URLSearchParams({ projectId: target }), {
        cache: 'no-store',
      });
      if (!(await verifyProject()) || !matchesNav()) return;
      ({ documents, plans, designChecks, signer, changeRequests = [] } = latest);
    } else if (planning) plans.push(result);
    else if (remove) documents = documents.filter((d) => d !== editing);
    else if (editing) documents[documents.indexOf(editing)] = result;
    else documents.push(result);
    openItem(
      remove
        ? undefined
        : result.taskGeneration || tracked
          ? documents.find((d) => d.id === result.id)
          : result,
      false,
      // 続けて影響を確かめられるよう、直す前の版と比べて開く。
      result.changeRequest?.base
        ? { analyze: true, base: { digest: result.changeRequest.base, label: '直す前の版' } }
        : undefined,
    );
    $('status').textContent = remove ? '資料を削除しました。' : '保存しました。';
    if (result.changeRequest) {
      const { id, number } = result.changeRequest;
      $('status').append(
        ' 変更要求 CR-' + number + ' に、直す前と直した後の版を残しました。 ',
        requestLink(id, '変更要求に戻る'),
      );
    } else if (chosen)
      $('status').append(' 本文の版が変わっていないため、変更要求には何も残していません。');
    if (checkOf(editing)?.state === 'stale')
      $('status').append(
        ' この設計書は要再確認のままです。見直しが終わったら「仕様書との確認」で確認済みにしてください。',
      );
    const affected = Object.values(designChecks?.designs ?? {}).filter((row) =>
      row.specs.some((spec) => spec.id === result.id && spec.state === 'stale'),
    ).length;
    if (affected)
      $('status').append(' この仕様書に対応する設計書のうち' + affected + '件が要再確認です。');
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
    if (data.changeRequest) $('error').append(' ', catchUpButton());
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
  if (editing && confirm('「' + editing.title + '」を削除しますか？過去の版も消え、元に戻せません。基準の版に使った版は残ります。基準の版の記録を読めないときは、過去の版をすべて残します。' + (editing.type === 'SPEC' ? '要件の一覧で確定した要件の記録は残ります。変更要求の記録は残りますが、直す前と直した後の版は消えます。' : '')))
    save(true);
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
      ({ documents, plans, designChecks, signer, changeRequests = [] } = data);
      const wanted = planning ? null : new URLSearchParams(location.search).get('document');
      const found = documents.find((d) => d.id === wanted);
      const base = new URLSearchParams(location.search).get('base');
      openItem(
        wanted ? found : planning ? plans[0] : documents[0],
        false,
        // 変更要求から開いたときは、直す前の版を比較元にして影響分析を始める。
        found && base
          ? { analyze: true, base: { digest: base, label: '変更要求で直す前の版' } }
          : undefined,
      );
      // 別の資料を代わりに開くと、見直す対象を取り違える。
      if (wanted && !found)
        $('status').textContent =
          '指定された資料が見つかりません。削除された可能性があります。一覧から選び直してください。';
      loaded = true;
      checkDraft?.refresh();
      const view = new URLSearchParams(location.search).get('view');
      if (view === 'nonfunctional')
        mountNonfunctional($('nonfunctional'), target, api, verifyProject);
      if (view === 'baselines') mountBaselines($('baselines'), target, api, verifyProject);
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
