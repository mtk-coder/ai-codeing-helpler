import { api } from '/static/api/client.js';
import { el } from '/static/utils/dom.js';

const messages = {
  disconnected: 'GitHub にログインしてください。',
  unlinked: 'この案件にリポジトリを紐付けてください。',
  forbidden: '配布版では「ローカルの履歴を表示」を選んでください。独自 App は Metadata と Contents の読み取り権限が必要です。',
  limited: 'GitHub の取得制限に達しました。時間をおいて再取得してください。',
  unavailable: '履歴を取得できません。接続を確認してください。',
  stale: '接続または案件が変わりました。再読込してください。',
  truncated: '取得上限に達しました。',
};
function button(label, onclick, cls) {
  return Object.assign(el('button', label, cls), { onclick, type: 'button' });
}
function field(parent, title, input) {
  const label = el('label', title);
  label.append(input);
  parent.append(label);
  return input;
}
function select(values, value) {
  const node = el('select');
  for (const item of values) node.append(el('option', item));
  node.value = value;
  return node;
}
function details(label) {
  const node = el('details');
  node.append(el('summary', label));
  return node;
}
const short = (sha) => sha.slice(0, 10);
function historyView(root, h) {
  root.append(el('strong', h.fullName + ' ・ 実在 ' + h.branches.length + ' 本'));
  const { branchLimit, commitsPerTip } = h.scope;
  root.append(
    el(
      'p',
      '最大 ' +
        branchLimit +
        ' 本・先端ごとに ' +
        commitsPerTip +
        ' 件。分岐元のブランチは不明です。取得範囲外の名前の衝突は未確認です。',
      'hint',
    ),
  );
  if (h.status === 'partial' || h.truncated)
    root.append(el('p', '一部のみ取得。' + (messages[h.reason] ?? messages.truncated), 'blocked'));
  const log = details('実履歴 ・ ' + h.commits.length + ' コミット（子 ← 親）');
  const tree = el('div', undefined, 'commit-tree');
  const nodes = new Map();
  const known = new Set(h.commits.map((c) => c.sha));
  const tips = new Map();
  for (const { name, sha } of h.branches) {
    if (!tips.has(sha)) tips.set(sha, []);
    tips.get(sha).push(name);
    if (!known.has(sha))
      log.append(el('p', name + ' ・ ' + short(sha) + ' 親は取得範囲外', 'real'));
  }
  for (const { sha, parents } of h.commits) {
    const row = el('div', undefined, 'real');
    row.append(el('code', short(sha)), ' ' + (tips.get(sha)?.join(' / ') ?? ''));
    if (!parents.length) row.append(' ・ 親なし');
    for (const parent of parents)
      row.append(el('span', short(parent) + (known.has(parent) ? '' : '（範囲外）'), 'parent'));
    row.title = sha + ' ← ' + parents.join(' / ');
    nodes.set(sha, row);
    tree.append(row);
  }
  log.append(tree);
  root.append(log);
  if (typeof ResizeObserver === 'undefined') return;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  tree.prepend(svg);
  const observer = new ResizeObserver(() => {
    if (!log.open) return;
    svg.replaceChildren();
    const middle = (sha) => {
      const row = nodes.get(sha);
      return row.offsetTop + row.offsetHeight / 2;
    };
    let lane = 0;
    for (const { sha, parents } of h.commits) {
      const y = middle(sha);
      for (const parent of parents) {
        if (!nodes.has(parent)) continue;
        const path = document.createElementNS(ns, 'path');
        const x = 6 + 8 * (lane++ % 4);
        path.setAttribute('d', 'M40 ' + y + ' H' + x + ' V' + middle(parent) + ' H40');
        svg.append(path);
      }
    }
  });
  observer.observe(tree);
  return () => observer.disconnect();
}

// 各線の両端は実際のカード位置から求める。折り返しや詳細の開閉にも追従する。
function connect(graph, points, rows) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  graph.prepend(svg);
  const observer = new ResizeObserver(() => {
    const rect = graph.getBoundingClientRect();
    svg.replaceChildren();
    for (const row of rows) {
      if (row.pending) continue;
      const end = points.get(row.taskId).getBoundingClientRect();
      for (const id of row.dependsOn.length ? row.dependsOn : [null]) {
        const start = points.get(id).getBoundingClientRect();
        const x = start.left + start.width / 2 - rect.left,
          y = start.bottom - rect.top;
        const u = end.left + end.width / 2 - rect.left,
          v = end.top - rect.top;
        const path = document.createElementNS(ns, 'path');
        const bypass =
          v - y > 50 ? ' H' + (id === null ? 3 : rect.width - 3) + ' V' + (v - 12) : '';
        path.setAttribute('d', 'M' + x + ' ' + y + ' V' + (y + 12) + bypass + ' H' + u + ' V' + v);
        svg.append(path);
      }
    }
  });
  for (const node of points.values()) observer.observe(node);
  observer.observe(graph);
  return () => observer.disconnect();
}

const refLabel = (ref) =>
  ref.startsWith('refs/heads/') ? 'ローカル • ' + ref.slice(11) : 'リモート追跡 • ' + ref.slice(13);

// 子が先に並ぶ履歴で、各親が現れるまでその列を確保する。合流先は同じ列を共有する。
function commitGraph(panel, data, labels) {
  const graph = el('div', undefined, 'local-log');
  const known = new Set(data.commits.map((c) => c.sha));
  const lanes = [];
  const colors = ['#67e2c4', '#f9bc68', '#bdaaff', '#74c6ff', '#ff98aa'];
  const ns = 'http://www.w3.org/2000/svg';
  function lane(sha) {
    let i = lanes.indexOf(sha);
    if (i < 0) {
      i = lanes.indexOf(null);
      if (i < 0) i = lanes.length;
      lanes[i] = sha;
    }
    return i;
  }
  const x = (i) => 14 + i * 18;
  for (const { sha, parents, subject } of data.commits) {
    const row = el('div', undefined, 'log-entry');
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('preserveAspectRatio', 'none');
    function line(d, i) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      path.setAttribute('stroke', colors[i % colors.length]);
      path.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.append(path);
    }
    lanes.forEach((target, i) => {
      if (target) line('M' + x(i) + ' 0 V' + (target === sha ? 50 : 100), i);
    });
    const col = lane(sha);
    lanes[col] = null;
    const outside = [];
    for (const parent of parents) {
      if (!known.has(parent)) {
        outside.push(short(parent));
        continue;
      }
      if (!lanes.includes(parent) && !lanes[col]) lanes[col] = parent;
      const to = lane(parent);
      line('M' + x(col) + ' 50 C' + x(col) + ' 75 ' + x(to) + ' 67 ' + x(to) + ' 90 V100', to);
    }
    const dot = document.createElementNS(ns, 'line');
    for (const end of ['1', '2']) {
      dot.setAttribute('x' + end, x(col));
      dot.setAttribute('y' + end, '50');
    }
    dot.setAttribute('stroke', colors[col % colors.length]);
    dot.setAttribute('stroke-width', '8');
    dot.setAttribute('stroke-linecap', 'round');
    dot.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(dot);
    const text = el('div');
    labels(text, sha);
    text.append(el('code', short(sha)), ' ' + subject);
    if (outside.length)
      text.append(el('small', '親は表示範囲外 • ' + outside.join('、'), 'blocked'));
    row.title = sha + ' ← ' + parents.join(' / ');
    const rail = el('div', undefined, 'rail');
    rail.append(svg);
    row.append(rail, text);
    graph.append(row);
  }
  const width = x(lanes.length);
  for (const svg of graph.querySelectorAll('svg')) {
    svg.setAttribute('viewBox', '0 0 ' + width + ' 100');
    svg.setAttribute('width', width);
  }
  panel.append(graph);
}

const linkLabel = (link) => {
  const status = {
    missing: '現在見つからない枝',
    uncertain: '継続性を要確認',
    snapshot: '保存先端のみ一致',
  };
  return (status[link.state] ? status[link.state] + ' • ' : '') + refLabel(link.ref);
};
const selectedTask = () => document.querySelector('#list button[aria-current=true]')?.value;

function localView(root, data, tasks, chosen, save) {
  let syncPicker;
  const { branches, current, head, links } = data;
  const names = new Map(tasks.map((t) => [t.id, t.title]));
  const byRef = new Map(branches.map((b) => [b.ref, b]));
  const tips = new Map();
  for (const { sha, ref } of branches) {
    if (!tips.has(sha)) tips.set(sha, []);
    tips.get(sha).push(ref);
  }
  const local = branches.filter((b) => b.ref.startsWith('refs/heads/')).length;
  root.replaceChildren();
  root.append(
    el(
      'strong',
      current
        ? '● 作業中　' + refLabel(current) + (head ? '' : '（初回コミット前）')
        : '◆ HEAD 分離　' + short(head),
      'working',
    ),
    el(
      'p',
      'ローカル ' +
        local +
        ' 本　リモート追跡 ' +
        (branches.length - local) +
        ' 本（取得済みのみ）　' +
        data.commits.length +
        ' コミット',
      'hint',
    ),
  );
  if (!branches.length && !head) root.append(el('p', 'コミットはまだありません。'));
  if (data.unavailable)
    root.append(el('p', '履歴を読み取れません。不足オブジェクトの取得は行いません。', 'blocked'));
  if (data.truncated || data.shallow)
    root.append(
      el(
        'p',
        (data.shallow ? '浅い履歴です。' : '') +
          (data.truncated ? '先頭 ' + data.limit + ' 件まで表示しています。' : ''),
        'blocked',
      ),
    );
  const labels = (parent, sha) => {
    if (!current && head === sha) parent.append(el('strong', '◆ HEAD 分離', 'working'));
    for (const ref of tips.get(sha) ?? []) {
      const tag = el(
        'span',
        (ref === current ? '● 作業中　' : '') + refLabel(ref),
        ref === current ? 'working' : 'ref-label',
      );
      for (const link of links.filter((l) => l.ref === ref && l.state === 'active'))
        tag.append(el('small', '↳ ' + names.get(link.taskId) + ' ・ ' + link.taskId));
      parent.append(tag);
    }
  };
  if (tasks.length && branches.length) {
    const form = el('div', undefined, 'local-links');
    const task = field(form, 'タスク', el('select'));
    for (const t of tasks)
      task.append(Object.assign(el('option', t.title + ' ・ ' + t.id), { value: t.id }));
    task.value = chosen.taskId ?? '';
    const branch = field(form, '実ブランチ', el('select'));
    for (const b of branches)
      branch.append(Object.assign(el('option', refLabel(b.ref)), { value: b.ref }));
    if (byRef.has(chosen.ref)) branch.value = chosen.ref;
    else if (byRef.has(current)) branch.value = current;
    const previous = () => links.find((l) => l.taskId === task.value && l.ref === branch.value);
    const submit = button('', () => {
      if (selectedTask() !== task.value) return;
      const linked = previous();
      if (
        linked?.state === 'uncertain' &&
        !confirm(
          names.get(task.value) +
            '（' +
            task.value +
            '）を現在の ' +
            refLabel(branch.value) +
            '（' +
            short(linked.sha) +
            '）に紐付け直しますか？',
        )
      )
        return;
      save(submit.dataset.action, linked ?? { taskId: task.value, ...byRef.get(branch.value) });
    });
    function update() {
      const linked = previous();
      const review = linked?.state === 'uncertain';
      submit.disabled = !task.value;
      submit.dataset.action = review ? 'localConfirm' : linked ? 'localUnlink' : 'localLink';
      submit.textContent = review
        ? '現在の枝に紐付け直す'
        : linked
          ? '紐付けを解除'
          : '実枝に紐付ける';
    }
    syncPicker = () => {
      task.value = selectedTask() ?? '';
      update();
    };
    branch.onchange = update;
    task.onchange = () => {
      // 一覧と同じ選択手続きを経由し、破棄確認がキャンセルされたら元に戻す。
      if (task.value !== selectedTask())
        [...document.querySelectorAll('#list button')].find((b) => b.value === task.value)?.click();
      syncPicker();
    };
    update();
    form.append(submit);
    root.append(form);
  } else if (!tasks.length)
    root.append(el('p', 'タスクを作成すると実枝に紐付けられます。', 'hint'));
  for (const l of links)
    if (l.state !== 'active') {
      const row = el(
        'p',
        linkLabel(l) +
          ' ↔ ' +
          names.get(l.taskId) +
          '（' +
          l.taskId +
          '） • 保存時 ' +
          (l.savedSha ? short(l.savedSha) : '不明') +
          (l.sha ? ' → 現在 ' + short(l.sha) : ''),
        'blocked',
      );
      row.append(
        ' ',
        button('保存した関連を解除', () => save('localUnlink', l)),
      );
      root.append(row);
    }
  const known = new Set(data.commits.map((c) => c.sha));
  for (const sha of new Set([...tips.keys(), head])) {
    if (!sha || known.has(sha)) continue;
    const row = el('div', short(sha) + ' ・ 履歴範囲外 ');
    labels(row, sha);
    root.append(row);
  }
  commitGraph(root, data, labels);
  return syncPicker;
}

export function branchPanel() {
  const get = (id) => document.getElementById('branch-' + id);
  const open = get('open'),
    panel = get('panel'),
    message = get('message'),
    link = get('link');
  link.href = '/github' + location.hash;
  let lastLocal = false,
    routeObserver,
    selectionObserver;
  let epoch = 0,
    dirty = false,
    disconnect,
    disconnectHistory;
  function reset() {
    epoch++;
    selectionObserver?.disconnect();
    get('saved')?.remove();
    routeObserver?.disconnect();
    get('local')?.remove();
    disconnect?.();
    disconnectHistory?.();
    open.disabled = dirty = false;
    open.onclick = null;
    open.textContent = 'GitHub の履歴と予定を表示';
    link.hidden = true;
    message.textContent = '';
    panel.inert = false;
    panel.replaceChildren();
  }
  const discard = () => !dirty || confirm('未保存のブランチ計画を破棄しますか？');
  function bind({ projectId, planId, tasks, active, current }, reopen) {
    const titles = new Map(tasks.map((t) => [t.id, t.title]));
    const taskIds = [...titles.keys()];
    let history, context, model, base, preview, graph, review, proposal, save, ai, settings;
    const post = (path, body) =>
      api('/api/tasks/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const request = (action, fields = {}) =>
      post('branches', { ...context, action, revision: model?.revision, ...fields });
    async function askAI(input) {
      try {
        return await post('branch-proposals', input);
      } catch (error) {
        if (error.status === 413)
          throw new Error(
            'AI 提案の要求が 4096 バイトを超えました。依存先を省略せず、手動で計画を編集・保存してください。',
            { cause: error },
          );
        if (error.status === 409 && input.action === 'send')
          throw new Error(
            error.message +
              ' 確認は5分間・1回限りです。再送する場合は「送信内容を確認」からやり直してください。',
            { cause: error },
          );
        throw error;
      }
    }
    function note(text, error = false) {
      message.textContent = text;
      message.classList.toggle('blocked', error);
    }
    async function run(operation) {
      if (open.disabled || !active()) return;
      const token = epoch;
      const live = () => token === epoch && active();
      const check = async () => live() && Boolean(await current()) && live();
      open.disabled = panel.inert = true;
      note('確認中…');
      try {
        if (await check()) await operation(check);
      } catch (error) {
        if (live()) {
          note(error.message, true);
          review?.replaceChildren();
        }
      } finally {
        if (token === epoch) open.disabled = panel.inert = false;
      }
    }
    function changed() {
      dirty = true;
      review.replaceChildren();
      proposal.replaceChildren();
      note('未保存です。「配置を確認」で順序と依存を再計算します。');
    }
    function card(row, byId) {
      const node = el('article', undefined, 'planned');
      const { taskId, dependsOn } = row;
      const names = (ids) => ids.map((id) => byId.get(id)?.branchName ?? id).join(' ＋ ');
      node.append(
        el('small', (row.pending ? '予定 ・ 要確認' : '予定 ' + row.order) + ' ・ ' + row.assignee),
        el('h4', titles.get(taskId)),
        el('code', row.branchName),
        el(
          'p',
          (dependsOn.length > 1 ? '合流 ← ' : dependsOn.length ? '先行 ← ' : '起点 ← ') +
            (names(dependsOn) || base.value),
          'hint',
        ),
      );
      if (row.reason) node.append(el('p', 'AI の理由 ・ ' + row.reason));
      if (row.conflictTaskIds.length)
        node.append(el('p', '競合の可能性 ・ ' + names(row.conflictTaskIds), 'blocked'));
      if (row.unknowns.length) node.append(el('p', row.unknowns.join(' / '), 'blocked'));
      const editor = details('仮名・順序・担当を編集');
      editor.append(el('small', taskId));
      const name = field(
        editor,
        '仮ブランチ名',
        Object.assign(el('input'), { value: row.branchName }),
      );
      const order = field(
        editor,
        '順序（同じ番号は並行）',
        Object.assign(el('input'), { type: 'number', min: 1, max: 999999, value: row.order }),
      );
      const owner = field(editor, '担当', select(['未割当', '人', 'AI Bot'], row.assignee));
      const confirmed = field(
        editor,
        '前提・競合を確認済み ',
        Object.assign(el('input'), { type: 'checkbox', checked: row.confirmed }),
      );
      for (const [key, input] of [
        ['branchName', name],
        ['order', order],
        ['assignee', owner],
        ['confirmed', confirmed],
      ]) {
        input.oninput = () => {
          row[key] =
            key === 'confirmed'
              ? input.checked
              : key === 'order'
                ? input.valueAsNumber
                : input.value;
          if (['order', 'branchName'].includes(key) && !row.manual.includes(key))
            row.manual.push(key);
          changed();
        };
      }
      if (row.extra.length || row.reason)
        editor.append(
          button('このタスクの AI 制約を外す', () => {
            Object.assign(row, {
              extra: [],
              conflictTaskIds: [],
              reason: '',
              unknowns: [],
              confirmed: false,
            });
            changed();
            update('check');
          }),
        );
      node.append(editor);
      return node;
    }
    function draw() {
      disconnect?.();
      graph.replaceChildren();
      const tip = history.branches.find((b) => b.name === base.value);
      save.disabled = !tip;
      if (!tip) {
        graph.append(
          el(
            'p',
            '保存した起点または既定ブランチが見つかりません。起点を選択してください。',
            'blocked',
          ),
        );
        return;
      }
      const anchor = el('div', '実在 ・ ' + tip.name + ' @ ' + short(tip.sha), 'real anchor');
      graph.append(anchor);
      const points = new Map([[null, anchor]]);
      const byId = new Map(model.rows.map((r) => [r.taskId, r]));
      const groups = new Map();
      for (const row of model.rows) {
        const order = row.pending ? Infinity : row.order;
        if (!groups.has(order)) groups.set(order, []);
        groups.get(order).push(row);
      }
      for (const [order, rows] of [...groups].sort(([a], [b]) => a - b)) {
        const lane = el('div', undefined, 'lane');
        if (order === Infinity)
          graph.append(el('h3', '要確認 ・ 前提、競合または先行作業が未確認です'));
        for (const row of rows) {
          const node = card(row, byId);
          lane.append(node);
          points.set(row.taskId, node);
        }
        graph.append(lane);
      }
      for (const error of model.errors) graph.append(el('p', error, 'blocked'));
      if (!tasks.length) graph.append(el('p', 'タスクを追加すると予定が表示されます。'));
      if (!model.errors.length && typeof ResizeObserver !== 'undefined')
        disconnect = connect(graph, points, model.rows);
    }
    function update(action, rows = model.rows) {
      return run(async (check) => {
        const tip = history.branches.find((b) => b.name === base.value);
        if (!tip) throw new Error('起点を選択してください。');
        const result = await request(action, { rows, base: tip.name, sha: tip.sha });
        if (!(await check())) return;
        model = result;
        changed();
        dirty = action !== 'save';
        draw();
        note(
          result.errors.join(' ') ||
            (dirty ? '配置を確認しました。未保存です。' : 'この計画をローカルに保存しました。'),
          Boolean(result.errors.length),
        );
      });
    }
    function showProposals(proposals) {
      const byId = new Map(proposals.map((p) => [p.taskId, p]));
      const rows = model.rows.map((row, i) => {
        const p = byId.get(row.taskId);
        if (!p || !tasks[i].dependsOn.every((id) => p.dependsOn.includes(id)))
          throw new Error('提案の依存関係を確認できません。');
        return {
          ...row,
          extra: p.dependsOn.filter((id) => !tasks[i].dependsOn.includes(id)),
          conflictTaskIds: p.conflictTaskIds,
          reason: p.reason,
          unknowns: p.unknowns,
          confirmed: false,
          branchName: row.manual.includes('branchName') ? row.branchName : p.branchName,
          order: row.manual.includes('order') ? row.order : p.order,
        };
      });
      proposal.replaceChildren(el('h3', 'AI の提案 ・ 手入力の仮名・順序・担当は維持します'));
      for (const p of proposals) {
        const labels = (ids) => ids.map((id) => titles.get(id)).join('、') || 'なし';
        proposal.append(
          el(
            'p',
            p.order +
              ' ・ ' +
              titles.get(p.taskId) +
              ' → ' +
              p.branchName +
              ' ／ 先行 ' +
              labels(p.dependsOn) +
              ' ／ 競合候補 ' +
              labels(p.conflictTaskIds) +
              ' ／ ' +
              p.reason +
              ' ' +
              p.unknowns.join('、'),
          ),
        );
      }
      proposal.append(
        button('提案を編集欄に反映', () => update('check', rows)),
        button('見送る', () => proposal.replaceChildren()),
      );
    }
    function prepare() {
      return run(async (check) => {
        review.replaceChildren();
        proposal.replaceChildren();
        const input = { projectId, planId, taskIds, ai: ai.value };
        await request('verify');
        if (!(await check())) return;
        const data = await askAI({ ...input, action: 'preview' });
        await request('verify');
        if (!(await check())) return;
        const { previewId, confirmation, endpoint, payload } = data;
        if (data.ai !== input.ai || !previewId || !confirmation || !endpoint || !payload)
          throw new Error('送信内容を確認できません。');
        const send = button('承認して送信', () =>
          run(async (valid) => {
            review.replaceChildren();
            await request('verify');
            if (!(await valid())) return;
            const result = await askAI({
              ...input,
              action: 'send',
              previewId,
              confirmation,
              approved: true,
            });
            await request('verify');
            if (!(await valid())) return;
            showProposals(result.proposals);
            note('AI の提案を確認してください。');
          }),
        );
        review.append(
          el('h3', input.ai + ' ・ ' + endpoint),
          el('pre', typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2)),
          el('p', '確認は5分間・1回限りです。外部に送信され、料金が発生する場合があります。'),
          send,
          button('取消', () => review.replaceChildren()),
        );
        note('送信先と送信全文を確認してください。');
      });
    }
    function render() {
      panel.replaceChildren();
      disconnectHistory = historyView(panel, history);
      if (!history.branches.length) {
        note('実ブランチがありません。');
        return;
      }
      base = field(
        panel,
        '起点の実ブランチ',
        select(context.names, model.base ?? history.defaultBranch),
      );
      base.onchange = () => {
        changed();
        draw();
      };
      graph = el('div', undefined, 'graph');
      save = button('計画を保存', () => update('save', model.rows), 'primary');
      const actions = el('div', undefined, 'actions');
      actions.append(
        button('配置を確認', () => update('check')),
        save,
      );
      panel.append(graph, actions);
      const area = details('AI に依存・競合・順序・仮名を相談');
      ai = field(area, '送信先', select(['Codex', 'Claude'], 'Codex'));
      settings = el('p');
      preview = button('送信内容を確認', prepare);
      review = el('div');
      proposal = el('div');
      ai.onchange = () => {
        review.replaceChildren();
        proposal.replaceChildren();
      };
      const config = Object.assign(el('a', 'AI 設定を開く'), {
        href: '/ai-settings' + location.hash,
      });
      area.append(settings, config, preview, review, proposal);
      area.ontoggle = async () => {
        if (!area.open) return;
        preview.disabled = true;
        const token = epoch;
        try {
          const status = await api('/api/ai-settings', { cache: 'no-store' });
          if (token !== epoch || !active() || !area.isConnected) return;
          const codex = status.state === 'ready',
            claude = status.claudeConfigured === true;
          settings.textContent =
            'Codex ' +
            (codex ? '準備完了' : status.state === 'busy' ? '処理中' : '未接続') +
            ' ・ Claude ' +
            (claude ? '設定済み' : '未設定');
          ai.options[0].disabled = !codex;
          ai.options[1].disabled = !claude;
          if (ai.selectedOptions[0]?.disabled) {
            ai.value = codex ? 'Codex' : 'Claude';
            ai.onchange();
          }
          preview.disabled = !codex && !claude;
        } catch {
          if (token === epoch && area.isConnected)
            settings.textContent = 'AI 設定を確認できません。';
        }
      };
      if (tasks.length) panel.append(area);
      draw();
      note(
        model.errors.join(' ') ||
          (model.revised
            ? 'タスクが変わりました。手入力を保持し、以前の AI の依存・競合と確認済みの印を外しました。再確認して保存してください。'
            : ''),
        Boolean(model.errors.length),
      );
    }
    const query = new URLSearchParams(location.search);
    const local = button('ローカルの履歴を表示', () => loadLocal());
    local.id = 'branch-local';
    get('local')?.remove();
    open.before(local);
    open.hidden = !planId;
    const hint = document.querySelector('#branches > .hint');
    if (hint)
      hint.textContent =
        '配布版では「ローカルの履歴を表示」で取得済みの履歴を読みます。GitHub の履歴は Contents 読取権限のある独自 App 用です。GitHub の仮計画は破線で表示し、実枝への紐付けと分けて保存します。';
    const bound = epoch;
    let syncPicker;
    let saved = tasks.flatMap((t) => t.localBranchDetails ?? []);
    const controls = el('div');
    controls.id = 'branch-saved';
    const status = el('div');
    status.setAttribute('role', 'status');
    const entries = el('div');
    controls.append(entries, status);
    get('saved')?.remove();
    document.getElementById('identity')?.after(controls);
    function syncSelection() {
      if (bound !== epoch || !active()) return;
      syncPicker?.();
      entries.replaceChildren();
      status.textContent = '';
      for (const link of saved.filter((l) => l.taskId === selectedTask())) {
        const row = el('p', linkLabel(link) + ' ');
        row.append(
          button('保存した関連を解除', () => {
            if (link.taskId === selectedTask() && saved.includes(link))
              loadLocal({ action: 'localUnlink', fields: link, fromTask: true });
          }),
        );
        entries.append(row);
      }
    }
    function annotate(links) {
      saved = links;
      for (const node of document.querySelectorAll('#list button')) {
        const detail = node.nextElementSibling;
        detail.querySelector('.branch-links')?.remove();
        const refs = links.filter((l) => l.taskId === node.value).map(linkLabel);
        if (refs.length)
          detail.append(el('small', '保存した関連　' + refs.join('、'), 'branch-links'));
      }
      syncSelection();
    }
    selectionObserver?.disconnect();
    selectionObserver = new document.defaultView.MutationObserver(syncSelection);
    selectionObserver.observe(document.getElementById('list'), {
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-current'],
    });
    queueMicrotask(() => {
      if (bound === epoch && active()) annotate(saved);
    });
    let localEpoch = 0;
    async function loadLocal(change) {
      if (bound !== epoch || !active() || open.disabled || !discard()) return;
      if (change?.fromTask) status.textContent = '確認中…';
      syncPicker = undefined;
      lastLocal = true;
      const attempt = ++localEpoch;
      const live = () => bound === epoch && attempt === localEpoch && active();
      dirty = false;
      disconnect?.();
      disconnectHistory?.();
      link.hidden = true;
      panel.replaceChildren();
      local.disabled = open.disabled = true;
      note('作業ツリーを確認中…');
      try {
        const state = await current();
        if (!live() || !state) return;
        if (!state.gitRoot) {
          note(
            '選択した案件の Git 作業ツリーを確認できません。プロジェクト設定で Git ルートを確認してください。',
            true,
          );
          return;
        }
        const input = { projectId, planId, gitRoot: state.gitRoot };
        const target = () => post('branches', { ...input, action: 'localTarget' });
        const before = await target();
        if (!live()) return;
        if (
          before.activeProjectId !== projectId ||
          before.gitRoot !== input.gitRoot ||
          JSON.stringify(before.titles) !== JSON.stringify([...titles])
        )
          throw new Error(messages.stale);
        const { activeProjectId, selectionRevision, revision } = before;
        const selected = { ...input, activeProjectId, selectionRevision, revision };
        if (change) {
          if (
            (!change.fromTask && JSON.stringify(change.before) !== JSON.stringify(before)) ||
            (change.fromTask && change.fields.taskId !== selectedTask())
          )
            throw new Error(messages.stale);
          const result = await post('branches', {
            ...selected,
            ...change.fields,
            action: change.action,
          });
          if (!live()) return;
          selected.revision = before.revision = result.revision;
        }
        const data = await post('branches', { ...selected, action: 'localOpen' });
        if (!live() || !(await current()) || !live()) return;
        const after = await target();
        if (!live()) return;
        if (JSON.stringify(after) !== JSON.stringify(before)) throw new Error(messages.stale);
        syncPicker = localView(
          panel,
          data,
          tasks,
          { taskId: selectedTask(), ref: change?.fields.ref },
          (action, fields) => {
            if (live()) loadLocal({ action, fields, before });
          },
        );
        annotate(data.links);
        local.textContent = 'ローカルを再読込';
        note(
          change
            ? change.action !== 'localUnlink'
              ? '実枝に紐付けました。'
              : '紐付けを解除しました。'
            : '',
        );
      } catch (error) {
        if (live()) note(error.message, true);
      } finally {
        if (bound === epoch && attempt === localEpoch) {
          local.disabled = open.disabled = false;
          if (change?.fromTask && change.fields.taskId === selectedTask())
            status.textContent = message.textContent;
        }
      }
    }
    open.onclick = () => {
      if (open.disabled || bound !== epoch || !active()) return;
      if (!discard()) return;
      syncPicker = undefined;
      lastLocal = false;
      dirty = false;
      disconnect?.();
      disconnectHistory?.();
      panel.replaceChildren();
      link.hidden = true;
      run(async (check) => {
        const data = await api('/api/github/history?' + new URLSearchParams({ projectId }), {
          cache: 'no-store',
        });
        if (!(await check())) return;
        if (!['ok', 'partial', 'empty'].includes(data.status) || data.projectId !== projectId) {
          link.hidden = false;
          throw new Error(messages[data.status] ?? messages.unavailable);
        }
        history = data;
        const { repositoryId, githubLinkVersion, selectionRevision, version } = data;
        context = {
          projectId,
          planId,
          repositoryId,
          githubLinkVersion,
          selectionRevision,
          version,
          names: history.branches.map((b) => b.name),
        };
        const result = await request('open');
        if (!(await check())) return;
        if (JSON.stringify(taskIds) !== JSON.stringify(result.taskIds))
          throw new Error('タスクが変わりました。再読込してください。');
        model = result;
        open.textContent = '履歴と計画を再取得';
        render();
      });
    };
    // 同じ /tasks 内の画面遷移ではモジュールも一覧も再初期化されない。
    routeObserver?.disconnect();
    routeObserver = new document.defaultView.MutationObserver(() => {
      if (
        document.body.dataset.view === 'branches' &&
        !dirty &&
        (lastLocal || !panel.childElementCount)
      )
        loadLocal();
    });
    routeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
    if (
      query.get('view') === 'branches' ||
      (!planId && !query.has('view')) ||
      (reopen && lastLocal)
    )
      loadLocal();
    else if (reopen) open.onclick();
  }
  return {
    bind,
    reset,
    discard,
    get open() {
      return Boolean(panel.childElementCount);
    },
  };
}
