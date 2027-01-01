import { api } from '/static/api/client.js';
import { el } from '/static/utils/dom.js';
import { createFold, entryFolds } from '/static/shared/fold.js';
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
  const name = '矛盾の詳細と直し方';
  const title = el('h2', name);
  const summary = el('p');
  const message = el('p');
  message.setAttribute('role', 'status');
  const off = el('p', undefined, 'conflict-warning');
  const result = el('div', undefined, 'conflict-result');
  const fold = createFold('conflict-list', name, { heading: 'h2' });
  fold.note.classList.add('attention');
  // AI の作成中は、届いた回答と食い違う入力をさせない。
  const list = el('fieldset', undefined, 'conflict-list');
  list.setAttribute('aria-label', '矛盾の一覧');
  fold.element.append(list);
  const detailFold = entryFolds();
  const actions = el('div', undefined, 'conflict-choose');
  const output = el('div', undefined, 'conflict-output');
  output.tabIndex = -1;
  output.setAttribute('role', 'group');
  output.setAttribute('aria-label', '送信前の確認');
  output.hidden = true;
  const proposal = el('div', undefined, 'conflict-output');
  proposal.tabIndex = -1;
  const history = el('div', undefined, 'conflict-history');
  const undo = el('div', undefined, 'conflict-output');
  undo.tabIndex = -1;
  undo.setAttribute('role', 'group');
  undo.setAttribute('aria-label', '元に戻す前の確認');
  undo.hidden = true;
  root.append(title, off, result, fold.element, summary, actions, message, output, proposal, history, undo);
  container.setAttribute('aria-label', name);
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
  // 入力した順番。読み込みを始めた後の入力を、届いた古い内容で上書きしない。
  const typed = new Map();
  let clock = 0;
  // 選んだ変更を反映したときの影響。今の選択と同じものだけを承認に使う。
  let impact;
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

  function mark(key) {
    dirty.add(key);
    typed.set(key, ++clock);
  }
  function saveSoon(key) {
    mark(key);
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
    const own = items;
    dirty.clear();
    try {
      await post({ action: 'save', items: values });
      return true;
    } catch (error) {
      if (own === items) {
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
    const details = el('details');
    const heading = el('summary');
    const note = el('span', '', 'fold-note');
    heading.append(el('h3', '詳細と直し方', 'fold-title'), note);
    details.append(heading);
    // 直し方を選んだ矛盾は、画面を移って戻っても入力が見えるように開いておく。
    detailFold(details, data.comparisonId + finding.id, index === 0 || Boolean(item.option));
    // 閉じたままでも、関係する資料と選んだ直し方が分かるようにする。
    const kinds = [...new Set(finding.sides.map((s) => s.label))].join('・');
    const showNote = () => {
      const picked = finding.options.find((o) => o.value === item.option);
      note.textContent = kinds + (picked ? '　選択中　' + picked.label : '');
    };
    showNote();
    const facts = el('dl');
    const add = (name, ...values) => {
      const description = el('dd');
      description.append(...values);
      facts.append(el('dt', name), description);
    };
    add('矛盾している箇所', ...finding.sides.map(side));
    add(
      'そう判断した理由',
      finding.reason ?? '照合結果に理由の記録がありません。再照合すると表示できます。',
    );
    add('影響', finding.impact);
    add('確認したいこと', finding.question);
    add('AI が示した解消案', finding.resolution);
    details.append(facts);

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
        const old = item.slots[slot.id];
        const box = area('直した後の文　' + slot.label, old?.text ?? slot.before, 3);
        box.input.maxLength = 20000;
        // どの文をもとに直したかも残し、先に反映した変更を古い文で戻さない。
        box.input.oninput = () => {
          item.slots[slot.id] = {
            text: box.input.value,
            base: item.slots[slot.id]?.base ?? slot.before,
          };
          touch();
        };
        extra.append(box.label);
        if (old && old.base !== slot.before) {
          const stale = el('div', undefined, 'conflict-stale');
          stale.append(
            el(
              'p',
              'この入力は、変わる前の文をもとにしています。このままでは修正案にできません。今の文は次のとおりです。',
              'conflict-warning',
            ),
            quote(slot.before),
            button('今の文から入力し直す', () => {
              delete item.slots[slot.id];
              touch();
              showInputs();
            }),
          );
          extra.append(stale);
        }
      }
    }
    showInputs();
    head.input.onchange = () => {
      item.selected = head.input.checked;
      touch();
    };
    details.append(choices);
    node.append(details);
    return node;
  }

  let manualButton, aiButton;
  function showActions() {
    const n = chosen().length;
    if (!manualButton) return;
    const open = data.findings.some((f) => f.options.some((o) => !o.disabled));
    manualButton.disabled = busy || !n;
    aiButton.disabled = busy || !n || !data.enabled;
    for (const node of actions.querySelectorAll('.conflict-pick')) node.disabled = busy;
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
        mark(finding.id);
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
    row.append(
      count,
      button('すべて選ぶ', choose(true), 'conflict-pick'),
      button('選択を外す', choose(false), 'conflict-pick'),
    );
    const make = el('div', undefined, 'conflict-actions');
    make.append(manualButton, aiButton, label);
    actions.replaceChildren(
      row,
      make,
      el(
        'p',
        'どちらも差分を示すだけです。チェックして承認するまで、資料もファイルも変わりません。',
      ),
      el(
        'p',
        '一度に反映できる変更は' +
          data.editLimit +
          'か所までです。超えるときは、分けて反映し、残りは続けて直してください。',
      ),
    );
    showActions();
  }

  function renderList() {
    list.replaceChildren(...data.findings.map(card));
    renderNote();
  }
  // 一覧を閉じても、残っている矛盾と未反映の修正案を見落とさないようにする。
  function renderNote() {
    const has = (...wanted) => (f) => f.sides.some((s) => wanted.includes(s.state));
    const count = (text, n) => n && text + ' ' + n + '件';
    fold.count.textContent = data.findings.length + '件';
    fold.note.textContent = [
      '矛盾が残っています',
      count('未反映の修正案', data.proposal?.edits.length),
      count('箇所が不明', data.findings.filter((f) => !f.located).length),
      count('照合後に変更あり', data.findings.filter(has('changed', 'missing')).length),
    ]
      .filter(Boolean)
      .join('・');
  }

  // 反映や取り消しの前に、増えるタスクと影響するタスクを件数と名前で示す。
  function effects({ created, tasks }, verb) {
    const nodes = [];
    const names = (rows) => {
      const ul = el('ul', undefined, 'conflict-tasks');
      ul.tabIndex = 0;
      ul.append(...rows.map((text) => el('li', text)));
      return ul;
    };
    if (created.length)
      nodes.push(
        el('p', verb + 'と、タスクが ' + created.length + '件増えます。', 'conflict-warning'),
        names(created),
      );
    if (tasks.length)
      nodes.push(
        el(
          'p',
          '影響するタスク ' +
            tasks.length +
            '件　照合結果と、まだ承認していない差分の候補が古くなります。続けるには再照合が必要です。',
          'conflict-warning',
        ),
        names(tasks.map((t) => t.title + (t.current ? '（いまのタスク）' : ''))),
      );
    return nodes.length ? nodes : [el('p', '増えるタスクと、影響するほかのタスクはありません。')];
  }

  function renderProposal() {
    const plan = data.proposal;
    if (!plan) return proposal.replaceChildren();
    const nameOf = (key) => data.findings.find((f) => f.id === key)?.part ?? key;
    const affected = el('div', undefined, 'conflict-impact');
    affected.setAttribute('role', 'status');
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
      const edits = checks.filter((c) => c.input.checked).map((c) => c.id);
      const key = [plan.id, ...edits].join();
      count.textContent = edits.length + '件 / ' + plan.edits.length + '件を承認';
      accept.disabled = busy || !edits.length || impact?.key !== key || !impact.value;
      if (!edits.length) return affected.replaceChildren();
      if (impact?.key !== key) {
        impact = { key };
        inspect(impact, { proposalId: plan.id, edits });
      }
      if (impact.value) affected.replaceChildren(...effects(impact.value, '反映する'));
      else if (impact.error)
        affected.replaceChildren(
          el('p', '影響するタスクを確かめられないため、反映できません。' + impact.error, 'conflict-warning'),
          button('もう一度確かめる', () => {
            impact = undefined;
            update();
          }),
        );
      else affected.replaceChildren(el('p', '影響するタスクを確かめています…'));
    };
    refresh = update;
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
      if (edit.outside)
        node.append(
          el(
            'p',
            '矛盾の箇所として示した行の外の変更を含みます。関係する変更か、差分で確かめてください。',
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
      nodes.push(affected, row);
      update();
    }
    proposal.setAttribute('role', 'group');
    proposal.setAttribute('aria-label', '修正案の確認と承認');
    proposal.replaceChildren(...nodes);
  }

  // 選択を変えた後に届いた古い確認は使わない。
  let refresh;
  async function inspect(own, extra) {
    try {
      own.value = await post({ action: 'check', ...extra });
    } catch (error) {
      own.error = error.status ? error.message : '接続を確認できません。';
    }
    if (own === impact && data?.proposal) refresh();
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
  const outcomes = {
    gone: '指摘が消えました',
    remains: '同じ箇所か資料への指摘が残っています',
    unknown: '消えたかを確認できません',
  };
  // コードは依頼文に指示を加えただけでは変わらない。残りの手順を最後まで示す。
  const codeSteps = (first) =>
    '「コードを直す」を選んだ矛盾は、コードがまだ変わっていません。' +
    first +
    '「差分生成を確認」で候補を選んで送信し、「この結果の承認へ」で差分を確かめてから承認すると、コードに反映されます。';
  function renderResult() {
    result.replaceChildren();
    if (data.previous) {
      const { rows } = data.previous;
      const left = rows.filter((r) => r.state !== 'gone').length;
      const ul = el('ul');
      ul.append(
        ...rows.map((r) =>
          el(
            'li',
            outcomes[r.state] +
              '　' +
              r.part +
              (r.reason ? '　' + r.reason : '') +
              (r.applied || r.reason ? '' : '（修正は反映していません）'),
          ),
        ),
      );
      const each = createFold('conflict-outcome', '矛盾ごとの結果');
      each.count.textContent = rows.length + '件';
      each.note.textContent = left ? '解消を確認できない ' + left + '件' : '';
      each.note.classList.add('attention');
      each.element.append(ul);
      result.append(
        el('h2', '直した後の照合結果'),
        el('p', left ? left + '件は解消を確認できません。' : '前回の矛盾はすべて消えました。'),
        each.element,
      );
      if (rows.some((r) => r.code) && data.status === 'clear')
        result.append(el('p', codeSteps('実装チャットの'), 'conflict-warning'));
    }
    const changed = data.findings.some((f) => f.sides.some((s) => s.state === 'changed'));
    if (!data.applied && !data.undone && !changed) return;
    result.append(
      el('h2', '再照合が必要です'),
      el(
        'p',
        [
          data.applied && data.applied + '件の修正を反映しました。',
          data.undone && data.undone + '件の修正を元に戻しました。',
          changed && '照合した後に変わった対象があります。',
        ]
          .filter(Boolean)
          .join('') + '矛盾が消えたかは、再照合するまで分かりません。',
      ),
    );
    if (data.undone)
      result.append(
        el(
          'p',
          '前に照合したものと同じ依頼文と資料に戻ったときは、二重の送信を防ぐため再照合を送れません。依頼文に確かめたい点を書き加えてから照合してください。',
        ),
      );
    if (data.code) result.append(el('p', codeSteps('再照合の後、')));
    result.append(recheckNode());
  }

  function renderHistory() {
    history.replaceChildren();
    if (!data.history.length) return;
    const past = createFold('conflict-applied', '反映した修正', { initial: false });
    past.count.textContent = data.history.length + '件';
    const undone = data.history.filter((r) => r.undoneAt).length;
    past.note.textContent = undone ? '元に戻した修正 ' + undone + '件' : '';
    past.element.append(
      el('p', 'このタスクで反映した修正です。今の文が反映した直後と同じなら、新しい順に元に戻せます。後から別の変更が入ったときは、変更前と反映後の文を見て手で戻してください。'),
    );
    const when = (value) => new Date(value).toLocaleString('ja-JP');
    for (const row of data.history) {
      const node = el('article');
      node.append(
        el('strong', row.label + '「' + row.title + '」　' + row.line + '行目'),
        el('p', when(row.at) + '　' + (row.origin === 'ai' ? 'AI の案を承認' : '手入力')),
      );
      if (row.before) node.append(el('p', '− 変更前'), quote(row.before, 'conflict-before'));
      node.append(el('p', '＋ 変更後'), quote(row.after.replace(/^\n/, ''), 'conflict-after'));
      if (row.undoneAt) node.append(el('p', '元に戻しました　' + when(row.undoneAt)));
      else {
        const back = button('元に戻す', () => planUndo(row.id));
        back.setAttribute('aria-label', '元に戻す　' + row.label + '「' + row.title + '」　' + row.line + '行目');
        node.append(back);
      }
      past.element.append(node);
    }
    history.append(past.element);
  }

  const sourcePages = {
    spec: ['設計資料', '/design?view=documents'],
    design: ['設計資料', '/design?view=documents'],
    rule: ['規約・雛形', '/ai-rules.html?view=rules'],
    viewpoint: ['観点表', '/inspection?view=tables'],
  };
  function closeUndo() {
    undo.replaceChildren();
    undo.hidden = true;
  }
  const planUndo = (recordId) =>
    operate('元に戻す内容を確かめています…', async () => {
      const plan = await post({ action: 'undoCheck', recordId });
      const name = plan.label + '「' + plan.title + '」';
      const nodes = [el('h3', '元に戻す前の確認')];
      const row = el('div', undefined, 'conflict-actions');
      const cancel = button('取り消す', () => {
        closeUndo();
        say('取り消しました。何も変更していません。');
        history.querySelector('summary')?.focus();
      });
      if (!plan.possible) {
        nodes.push(el('p', name + '　' + plan.reason, 'conflict-warning'));
        nodes.push(
          el(
            'p',
            plan.before
              ? '手で戻すときは、反映後の文を探し、変更前の文に直してください。'
              : '文を加えた修正です。手で戻すときは、反映後の文を探して消してください。',
          ),
        );
        if (plan.before) nodes.push(el('p', '− 変更前'), quote(plan.before, 'conflict-before'));
        nodes.push(el('p', '＋ 反映後'), quote(plan.after.replace(/^\n/, ''), 'conflict-after'));
        const page = sourcePages[plan.kind];
        nodes.push(
          page
            ? link(page[0] + 'の画面を開く', page[1])
            : el('p', '依頼文は、実装チャットの入力欄で直せます。'),
        );
        row.append(cancel);
      } else {
        const check = field('checkbox', '');
        check.label.append(el('strong', '元に戻す　' + name), '　' + plan.line + '行目');
        const accept = button(
          'チェックした修正を元に戻す',
          () => applyUndo(plan, check.input.checked),
          'primary',
        );
        accept.disabled = true;
        check.input.onchange = () => {
          accept.disabled = busy || !check.input.checked;
        };
        nodes.push(el('p', 'まだ戻していません。差分を確かめ、チェックを入れて承認してください。'));
        nodes.push(
          check.label,
          el('p', '− 今の文'),
          quote(plan.after.replace(/^\n/, ''), 'conflict-before'),
          el('p', '＋ 戻した後の文'),
          plan.before ? quote(plan.before, 'conflict-after') : el('p', 'この文を取り除きます。'),
          ...effects(plan.impact, '元に戻す'),
        );
        if (plan.remaining.length)
          nodes.push(
            el(
              'p',
              '反映で増えたタスクは消えません。不要なら作業の画面で整理してください　' +
                plan.remaining.join('、'),
              'conflict-warning',
            ),
          );
        row.append(accept, cancel);
      }
      undo.replaceChildren(...nodes, row);
      undo.hidden = false;
      say(plan.possible ? '差分を確認してください。まだ戻していません。' : '自動では戻せません。理由を確認してください。');
      undo.focus();
    });
  const applyUndo = (plan, approved) =>
    approved &&
    operate('元に戻しています…', async () => {
      await post({
        action: 'undo',
        recordId: plan.id,
        version: plan.version,
        impact: plan.impact.digest,
        approved: true,
      });
      await load();
      say('元に戻しました。矛盾が残っているかは、再照合で確かめてください。');
      (result.querySelector('.conflict-actions button, .conflict-actions a') ?? message).focus();
    });

  function render() {
    const n = data.findings.length;
    container.hidden = !data.comparisonId && !data.history.length;
    if (container.hidden) return;
    title.hidden = n > 0;
    fold.element.hidden = !n;
    summary.textContent = n
      ? n + '件の指摘があります。詳細を確かめ、直し方を選んでください。'
      : data.comparisonId
        ? '最新の意味照合では、矛盾は見つかりませんでした。'
        : 'このタスクの意味照合の結果はありません。';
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
    list.disabled = value;
    for (const node of proposal.querySelectorAll('button, input')) node.disabled = value;
    if (!value && data) renderProposal();
    showActions();
  }

  async function load(next = scope) {
    const own = ++generation;
    const changed = JSON.stringify(next) !== JSON.stringify(scope);
    // 取り直す前に、自動保存を待っている入力を先に保存する。
    await save();
    if (own !== generation) return false;
    if (changed) {
      data = undefined;
      impact = undefined;
      items = {};
      dirty.clear();
      container.hidden = true;
      closeConfirm();
      closeUndo();
      say('');
    }
    if (changed) scope = next;
    if (!scope?.projectId || !scope.taskId) return false;
    const started = clock;
    try {
      const value = await api(path + '?' + new URLSearchParams(scope));
      if (own !== generation) return false;
      const same = data?.comparisonId === value.comparisonId;
      if (!same) {
        items = {};
        dirty.clear();
        closeConfirm();
        closeUndo();
        // 前の照合への操作の結果を、新しい結果の下に残さない。
        say('');
      }
      // 表示中の欄が持つ入力を別の物に替えず、保存済みの内容だけを写す。
      let refreshed = false;
      for (const { id: key, item } of value.findings) {
        if (!item || dirty.has(key) || typed.get(key) > started) continue;
        if (JSON.stringify(itemOf(key)) === JSON.stringify(item)) continue;
        Object.assign(itemOf(key), item);
        refreshed = true;
      }
      // 内容が同じなら描き直さず、入力中のカーソルと開閉を保つ。
      const before = same && JSON.stringify({ ...data, findings: data.findings.map(strip) });
      data = value;
      if (before !== JSON.stringify({ ...value, findings: value.findings.map(strip) })) render();
      else if (refreshed) {
        renderList();
        showActions();
      }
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
    closeUndo();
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
      const seen = impact?.value?.digest;
      impact = undefined;
      await post({ action: 'apply', proposalId: data.proposal.id, edits, impact: seen, approved: true });
      await load();
      say(edits.length + '件を反映しました。矛盾が消えたか、再照合で確かめてください。');
      result.querySelector('.conflict-actions button, .conflict-actions a')?.focus();
    });
  };
  return { load, recheck: () => data?.comparisonId && { request: data.request, conditions: data.conditions } };
}
