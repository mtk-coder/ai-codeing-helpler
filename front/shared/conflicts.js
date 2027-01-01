import { api } from '/static/api/client.js';
import { el } from '/static/utils/dom.js';
import { createFold } from '/static/shared/fold.js';
import { guardPresses } from '/static/components/press-guard.js';

const verdicts = { conflict: '矛盾', ambiguous: '曖昧', insufficient: '根拠不足' };
const states = {
  changed: '照合した後に内容が変わりました。引用は照合時のものです。再照合してください。',
  missing: '対象が見つからないか、照合した後に変わりました。引用は照合時のものです。',
  unknown: '箇所を特定できません。AI の回答から、原文と一致する箇所を確かめられませんでした。',
};
const path = '/api/conflicts';
let serial = 0;

function button(text, run, className) {
  const node = el('button', text, className);
  node.type = 'button';
  node.onclick = run;
  return node;
}
function link(text, href) {
  const node = el('a', text);
  node.href = href + location.hash;
  return node;
}
function field(type, text, name) {
  const input = el('input');
  input.type = type;
  if (name) input.name = name;
  const label = el('label');
  label.append(input, text);
  return { input, label };
}
function quote(text, className) {
  const node = el('pre', text, className);
  node.tabIndex = 0;
  return node;
}
function area(title, value, rows = 2) {
  const label = el('label', title);
  const input = el('textarea');
  input.rows = rows;
  input.value = value;
  label.append(input);
  return { label, input };
}
const range = ({ line, endLine }) =>
  line ? line + (endLine > line ? '〜' + endLine : '') + '行目' : '';

// 照合で見つかった矛盾の詳細・直し方・修正案・承認を1か所で扱う。影響分析とチャットで共用する。
export function mountConflicts(container, { onRecheck, recheckHref } = {}) {
  const id = 'conflicts-' + ++serial;
  const root = el('div', undefined, 'conflicts');
  const title = el('h2', '矛盾の詳細と直し方');
  title.id = id;
  const summary = el('p');
  const message = el('p');
  message.setAttribute('role', 'status');
  const off = el('p', undefined, 'conflict-warning');
  const result = el('div');
  const list = el('div');
  const actions = el('div');
  const output = el('div', undefined, 'conflict-output');
  output.tabIndex = -1;
  output.setAttribute('role', 'group');
  output.setAttribute('aria-label', '送信前の確認');
  output.hidden = true;
  const proposal = el('div', undefined, 'conflict-output');
  proposal.tabIndex = -1;
  const history = el('div');
  root.append(title, summary, off, result, list, actions, message, output, proposal, history);
  container.setAttribute('aria-labelledby', id);
  container.replaceChildren(root);
  guardPresses(root, { own: true });

  let scope,
    data,
    generation = 0,
    busy = false,
    timer,
    pending = Promise.resolve();
  let items = {};
  // 保存できていない入力。取り直した内容で上書きしない。
  const dirty = new Set();
  let provider = 'Claude';
  // 反映に失敗しても、入れたチェックを残す。
  const approved = new Set();
  const body = (extra) => ({ ...scope, comparisonId: data.comparisonId, ...extra });
  function post(extra, suffix = '') {
    const text = JSON.stringify(body(extra));
    return api(path + suffix, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: text,
      // 画面を離れても保存を終える。ブラウザーの上限を超える長い入力だけは通常の通信にする。
      keepalive: extra.action === 'save' && text.length < 20000,
    });
  }
  const say = (text) => {
    message.textContent = text;
  };
  const itemOf = (key) => (items[key] ??= { option: '', note: '', selected: false, slots: {} });
  const chosen = () => data.findings.filter((f) => itemOf(f.id).selected).map((f) => f.id);

  function saveSoon(key) {
    dirty.add(key);
    clearTimeout(timer);
    timer = setTimeout(save, 400);
  }
  // 画面を移っても選択と入力が残るよう、変えた矛盾だけを案件に保存する。
  function save() {
    clearTimeout(timer);
    pending = pending.then(send);
    return pending;
  }
  async function send() {
    if (!dirty.size || !data?.comparisonId) return true;
    const keys = [...dirty];
    const values = structuredClone(Object.fromEntries(keys.map((key) => [key, itemOf(key)])));
    const own = generation;
    dirty.clear();
    try {
      await post({ action: 'save', items: values });
      return true;
    } catch (error) {
      if (own === generation) {
        for (const key of keys) dirty.add(key);
        say(
          '選択と入力を保存できません。この画面には残しています。' +
            (error.status ? error.message : ''),
        );
      }
      return false;
    }
  }
  // 画面を離れるときは、待たずに最後の入力を送る。
  addEventListener('pagehide', () => {
    clearTimeout(timer);
    if (dirty.size) send();
  });

  function side(row) {
    const node = el('div', undefined, 'conflict-side');
    const place = [row.heading && '見出し「' + row.heading + '」', range(row)]
      .filter(Boolean)
      .join('　');
    const name = el('p');
    name.append(
      el('strong', row.label + (row.name ? '「' + row.name + '」' : '')),
      place ? '　' + place : '',
    );
    node.append(name);
    if (row.quote !== undefined) node.append(quote(row.quote));
    if (states[row.state]) node.append(el('p', states[row.state], 'conflict-warning'));
    return node;
  }

  function card(finding, index) {
    const item = itemOf(finding.id);
    const node = el('article');
    const head = field('checkbox', '');
    head.input.checked = item.selected;
    const text = el('strong', verdicts[finding.status] + '　' + finding.part);
    head.label.append(text);
    node.append(head.label);
    if (finding.applied) node.append(el('span', '修正を反映済み・再照合で確認', 'conflict-tag'));
    // 箇所が不明なこと・照合後の変更は、詳細を閉じても見えるようにする。
    if (!finding.located)
      node.append(
        el(
          'p',
          '食い違う箇所の両方は特定できません。特定できた箇所だけを示しています。',
          'conflict-warning',
        ),
      );
    if (finding.sides.some((s) => s.state === 'changed' || s.state === 'missing'))
      node.append(
        el(
          'p',
          '照合した後に変わった対象があります。古い箇所には反映しません。再照合してください。',
          'conflict-warning',
        ),
      );
    const fold = createFold('conflict-detail-' + (index + 1), '詳細と直し方', { initial: index === 0 });
    // 閉じたままでも、関係する資料と選んだ直し方が分かるようにする。
    const kinds = [...new Set(finding.sides.map((s) => s.label))].join('・');
    const showNote = () => {
      const picked = finding.options.find((o) => o.value === item.option);
      fold.note.textContent = kinds + (picked ? '　選択中　' + picked.label : '');
    };
    showNote();
    const details = el('dl');
    const add = (name, ...values) => {
      const description = el('dd');
      description.append(...values);
      details.append(el('dt', name), description);
    };
    add('矛盾している箇所', ...finding.sides.map(side));
    add(
      'そう判断した理由',
      finding.reason ?? '照合結果に理由の記録がありません。再照合すると表示できます。',
    );
    add('影響', finding.impact);
    add('確認したいこと', finding.question);
    add('AI が示した解消案', finding.resolution);
    fold.element.append(details);

    const choices = el('fieldset');
    choices.append(el('legend', '直し方'));
    const extra = el('div');
    const touch = () => {
      saveSoon(finding.id);
      closeConfirm();
      showActions();
    };
    finding.options.forEach((option, i) => {
      const row = el('div', undefined, 'conflict-option');
      const radio = field('radio', option.label, id + '-' + finding.id);
      radio.input.value = option.value;
      radio.input.checked = item.option === option.value;
      radio.input.disabled = Boolean(option.disabled);
      const note = el('p', option.changes);
      note.id = id + '-' + finding.id + '-' + i;
      radio.input.setAttribute('aria-describedby', note.id);
      radio.input.onchange = () => {
        item.option = option.value;
        // 直し方を選んだ矛盾は、そのまま対象に入れる。
        item.selected = head.input.checked = true;
        showInputs();
        showNote();
        touch();
      };
      row.append(radio.label, note);
      for (const warning of [option.original, option.disabled])
        if (warning) row.append(el('p', warning, 'conflict-warning'));
      choices.append(row);
    });
    choices.append(extra);
    function showInputs() {
      const { option } = item;
      extra.replaceChildren();
      if (!option) return;
      const required = { free: '直し方（必須）', dismiss: '矛盾ではないとする理由（必須）' }[
        option
      ];
      const note = area(required ?? '補足・条件（任意）', item.note);
      note.input.required = Boolean(required);
      note.input.maxLength = 4000;
      note.input.oninput = () => {
        item.note = note.input.value;
        touch();
      };
      extra.append(note.label);
      if (['code', 'dismiss'].includes(option)) return;
      const slots = finding.slots.filter((s) => option === 'free' || s.target === option);
      extra.append(
        el(
          'p',
          slots.length
            ? '自分で直すときは、次の文を直して「入力した内容で修正案を作る」を押します。AI に任せるときはそのままで構いません。'
            : '直せる箇所を特定できません。AI に修正案を作らせるか、資料の画面で直してください。',
        ),
      );
      for (const slot of slots) {
        const box = area('直した後の文　' + slot.label, item.slots[slot.id] ?? slot.before, 3);
        box.input.maxLength = 20000;
        box.input.oninput = () => {
          item.slots[slot.id] = box.input.value;
          touch();
        };
        extra.append(box.label);
      }
    }
    showInputs();
    head.input.onchange = () => {
      item.selected = head.input.checked;
      touch();
    };
    fold.element.append(choices);
    node.append(fold.element);
    return node;
  }

  let manualButton, aiButton;
  function showActions() {
    const n = chosen().length;
    if (!manualButton) return;
    const open = data.findings.some((f) => f.options.some((o) => !o.disabled));
    manualButton.disabled = busy || !n;
    aiButton.disabled = busy || !n || !data.enabled;
    actions.querySelector('.conflict-count').textContent = open
      ? n + '件を選択中'
      : '直せる対象がありません。再照合してください。';
  }
  function renderActions() {
    if (!data.findings.length) {
      actions.replaceChildren();
      manualButton = aiButton = undefined;
      return;
    }
    const choose = (value) => () => {
      for (const finding of data.findings) {
        itemOf(finding.id).selected = value;
        dirty.add(finding.id);
      }
      save();
      closeConfirm();
      renderList();
      showActions();
    };
    manualButton = button('入力した内容で修正案を作る', manual, 'primary');
    aiButton = button('AI に修正案を作らせる', () => prepare());
    const count = el('span', '', 'conflict-count');
    const label = el('label', '使う AI ');
    const select = el('select');
    select.append(...['Claude', 'Codex'].map((name) => new Option(name, name)));
    select.value = provider;
    select.onchange = () => {
      provider = select.value;
      closeConfirm();
    };
    label.append(select);
    const row = el('div', undefined, 'conflict-actions');
    row.append(count, button('すべて選ぶ', choose(true)), button('選択を外す', choose(false)));
    const make = el('div', undefined, 'conflict-actions');
    make.append(manualButton, aiButton, label);
    actions.replaceChildren(
      row,
      make,
      el(
        'p',
        'どちらも差分を示すだけです。チェックして承認するまで、資料もファイルも変わりません。',
      ),
    );
    showActions();
  }

  function renderList() {
    list.replaceChildren(...data.findings.map(card));
  }

  function renderProposal() {
    const plan = data.proposal;
    if (!plan) return proposal.replaceChildren();
    const nameOf = (key) => data.findings.find((f) => f.id === key)?.part ?? key;
    const nodes = [
      el(
        'h3',
        plan.origin === 'ai' ? 'AI の修正案（' + plan.provider + '）' : '入力から作った修正案',
      ),
      el('p', 'まだ反映していません。反映する変更にチェックを入れて承認してください。'),
    ];
    const checks = [];
    const accept = button('チェックした変更を反映', () => applyEdits(checks), 'primary');
    const count = el('span');
    const update = () => {
      const n = checks.filter((c) => c.input.checked).length;
      count.textContent = n + '件 / ' + plan.edits.length + '件を承認';
      accept.disabled = busy || !n;
    };
    plan.edits.forEach((edit, i) => {
      const node = el('article');
      const check = field('checkbox', '');
      check.input.disabled = !edit.current;
      check.input.checked = edit.current && approved.has(edit.id);
      check.input.onchange = () => {
        if (check.input.checked) approved.add(edit.id);
        else approved.delete(edit.id);
        update();
      };
      check.label.append(
        el(
          'strong',
          '変更 ' + (i + 1) + '　' + edit.label + (edit.title ? '「' + edit.title + '」' : ''),
        ),
        edit.line ? '　' + edit.line + '行目' + (edit.before ? '' : 'に追加') : '',
      );
      checks.push({ input: check.input, id: edit.id });
      node.append(check.label);
      if (!edit.current)
        node.append(
          el(
            'p',
            '修正案を作った後に対象が変わりました。この変更は反映できません。作り直してください。',
            'conflict-warning',
          ),
        );
      node.append(el('p', '直す矛盾　' + edit.conflicts.map(nameOf).join('・')));
      if (edit.before) node.append(el('p', '− 変更前'), quote(edit.before, 'conflict-before'));
      node.append(
        el('p', '＋ 変更後'),
        quote(edit.after.replace(/^\n/, ''), 'conflict-after'),
        el('p', '理由　' + edit.reason),
      );
      nodes.push(node);
    });
    if (plan.unresolved?.length) {
      const rest = el('ul');
      rest.append(...plan.unresolved.map((u) => el('li', nameOf(u.conflict) + '　' + u.reason)));
      nodes.push(el('h4', '修正案を作れなかった矛盾'), rest);
    }
    if (plan.edits.length) {
      const all = button('すべてにチェック', () => {
        for (const { input, id: key } of checks) {
          if (input.disabled) continue;
          input.checked = true;
          approved.add(key);
        }
        update();
      });
      const row = el('div', undefined, 'conflict-actions');
      row.append(all, count, accept);
      nodes.push(row);
      update();
    }
    proposal.setAttribute('role', 'group');
    proposal.setAttribute('aria-label', '修正案の確認と承認');
    proposal.replaceChildren(...nodes);
  }

  function recheckNode() {
    const row = el('div', undefined, 'conflict-actions');
    if (onRecheck)
      row.append(
        button(
          '直した内容で再照合へ進む',
          async () => {
            if (busy || !(await save())) return;
            onRecheck({ request: data.request, conditions: data.conditions });
          },
          'primary',
        ),
      );
    else if (recheckHref) row.append(link('実装チャットで再照合へ進む', recheckHref()));
    return row;
  }
  function renderResult() {
    result.replaceChildren();
    if (data.previous) {
      const rows = data.previous.rows;
      const left = rows.filter((r) => r.remains).length;
      const ul = el('ul');
      ul.append(
        ...rows.map((r) =>
          el(
            'li',
            (r.remains ? '同じ資料への指摘が残っています' : '指摘が消えました') +
              '　' +
              r.part +
              (r.applied ? '' : '（修正は反映していません）'),
          ),
        ),
      );
      result.append(
        el('h3', '直した後の照合結果'),
        el('p', left ? left + '件は解消を確認できません。' : '前回の矛盾はすべて消えました。'),
        ul,
      );
    }
    if (data.applied.length)
      result.append(
        el('h3', '再照合が必要です'),
        el(
          'p',
          data.applied.length +
            '件の修正を反映しました。矛盾が消えたかは、再照合するまで分かりません。',
        ),
        recheckNode(),
      );
    else if (data.findings.some((f) => f.sides.some((s) => s.state === 'changed')))
      result.append(recheckNode());
  }
  function renderHistory() {
    history.replaceChildren();
    if (!data.applied.length) return;
    const fold = createFold('conflict-applied', '反映した修正', { initial: false });
    fold.count.textContent = data.applied.length + '件';
    for (const row of data.applied) {
      const node = el('article');
      node.append(
        el('strong', row.label + '「' + row.title + '」　' + row.line + '行目'),
        el(
          'p',
          new Date(row.at).toLocaleString('ja-JP') +
            '　' +
            (row.origin === 'ai' ? 'AI の案を承認' : '手入力'),
        ),
      );
      if (row.before) node.append(el('p', '− 変更前'), quote(row.before, 'conflict-before'));
      node.append(el('p', '＋ 変更後'), quote(row.after.replace(/^\n/, ''), 'conflict-after'));
      fold.element.append(node);
    }
    history.append(fold.element);
  }

  function render() {
    const n = data.findings.length;
    container.hidden = !data.comparisonId;
    if (container.hidden) return;
    summary.textContent = n
      ? n + '件の指摘があります。詳細を確かめ、直し方を選んでください。'
      : '最新の意味照合では、矛盾は見つかりませんでした。';
    if (data.unfinished)
      summary.append(' これより後の照合は完了していないため、その前の結果を示しています。');
    off.hidden = data.enabled || !n;
    off.replaceChildren(
      'propose_conflict_fix がオフのため、AI による修正案は作れません。',
      link('設定 → Tool設定', '/settings?view=tools'),
      ' で有効にできます。選択肢と手入力での修正はそのまま使えます。',
    );
    renderResult();
    renderList();
    renderActions();
    renderProposal();
    renderHistory();
  }
  function closeConfirm() {
    output.replaceChildren();
    output.hidden = true;
  }
  function working(value) {
    busy = value;
    for (const node of proposal.querySelectorAll('button')) node.disabled = value;
    if (!value && data) renderProposal();
    showActions();
  }

  async function load(next = scope) {
    const changed = JSON.stringify(next) !== JSON.stringify(scope);
    if (changed) await save();
    const own = ++generation;
    if (changed) {
      data = undefined;
      items = {};
      dirty.clear();
      container.hidden = true;
      closeConfirm();
      say('');
    }
    if (changed) scope = next;
    if (!scope?.projectId || !scope.taskId) return false;
    try {
      const value = await api(path + '?' + new URLSearchParams(scope));
      if (own !== generation) return false;
      const same = data?.comparisonId === value.comparisonId;
      if (!same) {
        items = {};
        dirty.clear();
        closeConfirm();
        // 前の照合への操作の結果を、新しい結果の下に残さない。
        say('');
      }
      for (const finding of value.findings)
        if (!dirty.has(finding.id) && finding.item) items[finding.id] = finding.item;
      // 内容が同じなら描き直さず、入力中のカーソルと開閉を保つ。
      const before = same && JSON.stringify({ ...data, findings: data.findings.map(strip) });
      data = value;
      if (before !== JSON.stringify({ ...value, findings: value.findings.map(strip) })) render();
      return true;
    } catch (error) {
      if (own === generation) {
        container.hidden = false;
        say(
          '矛盾の詳細を取得できません。画面を更新してください。' +
            (error.status ? error.message : ''),
        );
      }
      return false;
    }
  }
  const strip = (finding) => ({ ...finding, item: null });

  async function operate(text, run) {
    if (busy) return;
    const own = scope;
    working(true);
    closeConfirm();
    say(text);
    try {
      if (!(await save())) return;
      await run();
    } catch (error) {
      if (own !== scope) return;
      say(
        error.status
          ? error.message
          : '接続を確認できません。送信済みの場合があります。自動で再送はしません。選択と入力は残しています。',
      );
      if (error.status) await load();
    } finally {
      if (own === scope) working(false);
      else busy = false;
    }
  }
  async function show(text) {
    await load();
    renderProposal();
    say(text);
    proposal.focus();
  }
  const manual = () =>
    operate('修正案を作っています…', async () => {
      await post({ action: 'draft', conflicts: chosen() });
      await show('修正案ができました。差分を確認してください。まだ反映していません。');
    });
  const prepare = () =>
    operate('送信内容を準備しています…', async () => {
      const request = { provider, conflicts: chosen() };
      confirmSending(request, await post({ ...request, action: 'preview' }, '/propose'));
      say('送信内容を確認してください。まだ送信していません。');
    });
  function confirmSending(request, prepared) {
    const { endpoint, payload, cautions, moreCautions } = prepared;
    const nodes = [
      el('h3', '送信前の確認'),
      el('p', '送信先　' + endpoint + ' ／ ' + payload.model),
      el('p', '以下の内容を外部に送信します。機密情報を含まないことを確認してください。'),
    ];
    const send = button(
      '承認して送信',
      () => deliver(request, prepared, consent?.input.checked),
      'primary',
    );
    let consent;
    if (cautions?.length) {
      nodes.push(
        el(
          'p',
          'この画面では値の一部を「●●●●」と伏せています。送信するのは、伏せる前の元の値です。',
          'conflict-warning',
        ),
      );
      const rows = el('ul');
      rows.append(
        ...cautions.map((c) =>
          el('li', c.place + '　' + c.line + '行目　「' + c.name + '」の近く'),
        ),
        ...(moreCautions ? [el('li', 'ほかに' + moreCautions + '件あります。')] : []),
      );
      consent = field('checkbox', '機密情報ではないことを確認しました');
      send.disabled = true;
      consent.input.onchange = () => {
        send.disabled = !consent.input.checked;
      };
      nodes.push(rows, consent.label);
    }
    const row = el('div', undefined, 'conflict-actions');
    row.append(
      send,
      button('取り消す', () => {
        closeConfirm();
        say('取り消しました。送信していません。');
        aiButton?.focus();
      }),
    );
    nodes.splice(3, 0, quote(JSON.stringify(payload, null, 2)));
    output.replaceChildren(...nodes, row);
    output.hidden = false;
    output.focus();
  }
  const deliver = (request, { confirmation }, acknowledged) =>
    operate(
      'AI が修正案を作成しています…　画面を移っても、完了した案はここに残ります。',
      async () => {
        await post(
          {
            ...request,
            action: 'send',
            approved: true,
            confirmation,
            ...(acknowledged ? { acknowledged } : {}),
          },
          '/propose',
        );
        await show('AI の修正案ができました。差分を確認してください。まだ反映していません。');
      },
    );
  const applyEdits = (checks) => {
    const edits = checks.filter((c) => c.input.checked).map((c) => c.id);
    return operate('反映しています…', async () => {
      await post({ action: 'apply', proposalId: data.proposal.id, edits, approved: true });
      await load();
      say(edits.length + '件を反映しました。矛盾が消えたか、再照合で確かめてください。');
      result.querySelector('button, a')?.focus();
    });
  };
  return { load, recheck: () => data && { request: data.request, conditions: data.conditions } };
}
