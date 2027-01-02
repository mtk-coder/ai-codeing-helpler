import { api } from '/static/api/client.js';
import { createFold, entryFolds, reveal } from '/static/shared/fold.js';
import { signedList, signedText, signerNote } from '/static/shared/signoff.js';
import { el } from '/static/utils/dom.js';

// 長い一覧は少しずつ示す。候補は、示した分だけを確定の対象にする。
const steps = { candidates: 100, review: 10, confirmed: 50, excluded: 50, withdrawn: 50 };
// 「…した日時」と、これまでの操作の両方に使うため、した形で書く。
const operations = {
  confirm: '確定した',
  exclude: '対象外にした',
  carry: '選んだ文で確定し直した',
  renumber: '今の番号で確定し直した',
  withdraw: '取り下げた',
  restore: '確定に戻した',
  erase: '文を消した',
};
const operated = (line) => operations[line?.action] ?? '操作した';
const reviewed = ['changed', 'missing', 'renumbered'];
const rowsText = (lines) =>
  lines.slice(0, 3).join('、') + (lines.length > 3 ? ' ほか' + (lines.length - 3) : '') + '行';
const marksText = (marks) =>
  marks.slice(0, 3).join('、') + (marks.length > 3 ? ' ほか' + (marks.length - 3) : '') || 'なし';
const short = (text) => (text.length > 60 ? text.slice(0, 60) + '…' : text).replace(/\s+/g, ' ');
const specName = ({ title, deleted }) => (title || '名前なし') + (deleted ? '（削除済み）' : '');

function button(text, click, className) {
  const node = el('button', text, className);
  node.type = 'button';
  node.onclick = click;
  return node;
}
function status() {
  const node = el('p');
  node.setAttribute('role', 'status');
  node.tabIndex = -1;
  return node;
}
// 結果が折りたたみの中や画面の外にあっても、見える場所に出す。
function show(node) {
  reveal(node);
  node.focus();
  node.scrollIntoView?.({ block: 'nearest' });
}

// 仕様書の行から要件を確定する。結果は、操作した場所に示す。
export function mountRequirements(root, projectId, request = api) {
  const view = document.defaultView;
  const title = el('h2', '要件の一覧');
  title.id = 'requirements-title';
  const message = status();
  const picker = el('select');
  picker.id = 'requirement-spec';
  const caption = el('label', '仕様書');
  caption.append(picker);
  const controls = el('div', undefined, 'actions');
  controls.append(
    caption,
    button('一覧を読み込み直す', () => reload()),
  );
  const body = el('div');
  root.replaceChildren(
    title,
    el(
      'p',
      '仕様書の行から要件の候補を出します。確定すると番号が付き、仕様書を書き換えた後も記録が残ります。確定しなくても、ほかの作業は進められます。',
    ),
    controls,
    message,
    body,
  );
  const folds = entryFolds();
  // 書きかけの選択。一覧を作り直しても、ほかの仕様書を見ても残す。
  const drafts = new Map();
  let data,
    busy = false,
    closed = false,
    wanted = new URL(view.location.href).searchParams.get('specId');
  function draft() {
    if (!drafts.has(data.specId))
      drafts.set(data.specId, { choices: new Map(), picks: new Map(), pages: {}, all: false });
    return drafts.get(data.specId);
  }
  const chosen = () => {
    const memory = drafts.get(data?.specId);
    return memory ? memory.choices.size + memory.picks.size : 0;
  };
  // 共通ナビが、画面を離れる前の確認に使う。
  const mark = () =>
    root.toggleAttribute(
      'data-unsaved',
      [...drafts.values()].some(({ choices, picks }) => choices.size || picks.size),
    );

  async function call(path, options, text, place) {
    busy = true;
    body.inert = controls.inert = true;
    place.textContent = text;
    try {
      const result = await request(path, { cache: 'no-store', ...options });
      if (closed) return;
      place.textContent = '';
      return result;
    } catch (error) {
      if (closed) return;
      if (!options.method) place.textContent = '読み込めませんでした。' + error.message;
      else
        place.textContent = [400, 409, 413].includes(error.status)
          ? '保存していません。' + error.message
          : '結果を確認できません。一覧を読み込み直して、保存されたかを確かめてください。';
    } finally {
      busy = false;
      body.inert = controls.inert = false;
    }
  }

  async function load(specId, place = message) {
    const query = new URLSearchParams({ projectId, ...(specId && { specId }) });
    const found = await call('/api/requirements?' + query, {}, '要件を読み込んでいます。', place);
    if (!found) return false;
    data = found;
    render();
    return true;
  }
  async function reload(place = message) {
    if (busy) return;
    const before = chosen();
    if (await load(data?.specId ?? wanted, place)) {
      const lost = before - chosen();
      message.textContent =
        '一覧を最新の内容にしました。' +
        (lost > 0
          ? '選んでいた内容のうち' +
            lost +
            '件は、対象の行か要件が一覧からなくなったため外しました。'
          : before
            ? '選んでいた内容は残しています。'
            : '');
    }
    if (!closed) show(place.isConnected ? place : message);
  }
  picker.onchange = async () => {
    const next = picker.value;
    if (!(await load(next)) && data) picker.value = data.specId ?? '';
    picker.focus();
  };
  // 送った後に表示を作り直し、result の文を、操作した行があった場所に示す。
  async function send(fields, place, notice, forget) {
    if (busy) return;
    const { specId, shown } = data;
    const done = await call(
      '/api/requirements',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, specId, shown, ...fields }),
      },
      '処理しています。',
      place,
    );
    if (closed) return;
    if (!done) {
      // 古い一覧のまま同じ操作を繰り返させない。選択は残す。
      if (!place.nextElementSibling?.matches('[data-reload]')) {
        const again = button('一覧を読み込み直す', () => reload(place));
        again.dataset.reload = '';
        place.after(again);
      }
      return show(place);
    }
    forget?.();
    data = done;
    render(notice);
    show(body.querySelector('[data-notice]'));
  }

  function remember() {
    const url = new URL(view.location.href);
    if (!data.specId || url.searchParams.get('specId') === data.specId) return;
    url.searchParams.set('specId', data.specId);
    view.history.replaceState(view.history.state, '', url);
  }

  function render(notice) {
    message.textContent = '';
    picker.replaceChildren(
      ...data.specs.map((spec) => {
        const counts = [
          spec.candidates && '候補 ' + spec.candidates + '件',
          spec.review && '要確認 ' + spec.review + '件',
        ].filter(Boolean);
        const option = el(
          'option',
          specName(spec) + (counts.length ? '　' + counts.join('・') : ''),
        );
        option.value = spec.id;
        return option;
      }),
    );
    picker.value = data.specId ?? '';
    caption.hidden = !data.specs.length;
    body.replaceChildren();
    if (data.unreadable)
      body.append(
        el(
          'p',
          '読めない要件の記録が' +
            data.unreadable +
            '件あります。消さずに残し、下の表示には含めていません。その文が候補に出ることがあります。',
          'attention',
        ),
      );
    if (!data.specId) {
      const link = el('a', '仕様書を登録する');
      link.href = '/design?view=documents' + view.location.hash;
      const empty = el('p', '仕様書がまだありません。');
      empty.append(' ', link);
      return body.append(empty);
    }
    remember();
    const spec = data.specs.find(({ id }) => id === data.specId);
    const memory = draft();
    // 一覧からなくなった行の選択だけを忘れる。
    const keys = new Set(data.candidates.map(({ key }) => key));
    for (const key of memory.choices.keys()) if (!keys.has(key)) memory.choices.delete(key);
    const review = data.confirmed.filter(({ state }) => reviewed.includes(state));
    for (const id of memory.picks.keys())
      if (!review.some((row) => row.id === id)) memory.picks.delete(id);
    mark();

    body.append(
      el(
        'p',
        '要件 ' +
          spec.confirmed +
          '件 ・ 候補 ' +
          spec.candidates +
          '件 ・ 要確認 ' +
          spec.review +
          '件',
        'requirement-counts',
      ),
    );
    if (spec.deleted)
      body.append(
        el('p', 'この仕様書は削除済みです。確定した要件の記録だけが残っています。', 'attention'),
      );
    else if (!data.readable)
      body.append(
        el(
          'p',
          '仕様書の本文を読めないため、今の文と比べられません。要件の記録は残っています。',
          'attention',
        ),
      );
    const options = targets();
    const groups = [
      ['review', '要確認', review, (row) => reviewItem(row, options)],
      ['candidates', '候補', data.candidates],
      ['confirmed', '確定した要件', data.confirmed, confirmedItem],
      ['excluded', '対象外', data.excluded, excludedItem, false],
      ['withdrawn', '取り下げ', data.withdrawn, withdrawnItem, false],
    ];
    for (const [key, name, rows, item, initial] of groups) {
      if (!rows.length && notice?.group !== key && !['candidates', 'confirmed'].includes(key))
        continue;
      const fold = createFold('requirement-' + key, name, { initial });
      fold.element.dataset.group = key;
      const total = key === 'candidates' ? rows.length + data.rest : rows.length;
      fold.count.textContent = total + '件';
      const text = typeof notice?.text === 'function' ? notice.text() : notice?.text;
      const told = notice?.group === key ? noticeLine(text) : undefined;
      if (key === 'candidates') {
        if (told) fold.element.append(told);
        fold.element.append(rows.length ? candidateForm(rows, review) : emptyCandidates(spec));
      } else if (rows.length || told) {
        if (key === 'review') fold.element.append(...renumberAll(rows));
        fold.element.append(...listed(key, rows, item, told, notice?.at));
      } else fold.element.append(el('p', 'まだありません。'));
      body.append(fold.element);
    }
  }
  function noticeLine(text) {
    const node = status();
    node.dataset.notice = '';
    node.textContent = text;
    return node;
  }
  function emptyCandidates(spec) {
    return el(
      'p',
      spec.deleted || !data.readable
        ? '候補はありません。'
        : spec.confirmed || data.excluded.length || data.withdrawn.length
          ? '新しい候補はありません。'
          : '候補になる行がありません。見出しとコードは候補に含めません。',
    );
  }

  // 件数の多い一覧を区切って示す。told は、操作した行があった場所に出す結果。
  function listed(key, rows, item, told, at = 0) {
    const { pages } = draft();
    const list = el('ul', undefined, 'requirement-list');
    const more = button('', () => {
      const from = shown;
      pages[key] = shown + steps[key];
      add(pages[key]);
      list.querySelectorAll(':scope > li')[from]?.querySelector('input, strong')?.focus();
    });
    let shown = 0;
    function add(until) {
      const next = rows.slice(shown, until);
      list.append(...next.map((row, i) => item(row, shown + i)));
      shown += next.length;
      more.hidden = shown >= rows.length;
      more.textContent = '続きを表示（残り' + (rows.length - shown) + '件）';
    }
    add(Math.max(pages[key] ?? steps[key], told ? at + 1 : 0));
    if (told) {
      const line = el('li');
      line.append(told);
      list.insertBefore(line, list.children[at] ?? null);
    }
    return [list, more];
  }

  function candidateForm(rows, review) {
    const memory = draft();
    const { choices, pages } = memory;
    // 要件でなさそうな行は、初めはチェックしない。変えた行だけを覚える。
    const isOn = (row) => choices.get(row.key) ?? !row.hint;
    const choose = (row, on) => {
      if (on === !row.hint) choices.delete(row.key);
      else choices.set(row.key, on);
    };
    const form = el('form', undefined, 'requirement-form');
    form.setAttribute('aria-label', '候補を確定する');
    form.autocomplete = 'off';
    form.append(
      el(
        'p',
        '要件でない行はチェックを外します。外した行は「対象外」として残り、次からは候補に出ません。後で候補に戻せます。',
      ),
    );
    if (data.commented)
      form.append(
        el('p', '複数行のコメントの中の' + data.commented + '行は、候補に含めていません。'),
      );
    const missing = review.filter(({ state }) => state === 'missing').length;
    if (missing)
      form.append(
        el(
          'p',
          '対応する文がない要件が' +
            missing +
            '件あります。文を書き直しただけの行は、ここで確定せず、先に上の「要確認」で引き継いでください。',
          'attention',
        ),
      );
    const boxes = [];
    const save = el('button', '', 'primary');
    const rest = el('p');
    const all = el('input');
    all.type = 'checkbox';
    all.checked = memory.all;
    const allText = el('span');
    const allLine = el('label', undefined, 'requirement-all');
    allLine.append(all, ' ', allText);
    // 確定に送る行。表示していない行は、人が選んだときだけ含める。
    const sending = () => (all.checked ? rows : rows.slice(0, boxes.length));
    function count() {
      const target = sending();
      const on = target.filter(isOn).length;
      const out = target.length - on;
      const unseen = target.length - boxes.length;
      save.textContent =
        (on
          ? '選んだ' + on + '件を確定' + (out ? '（外した' + out + '件は対象外）' : '')
          : '外した' + out + '件を対象外にする') +
        (unseen ? '。うち' + unseen + '件は表示していません' : '');
      const hidden = rows.slice(boxes.length);
      allLine.hidden = !hidden.length;
      const hinted = hidden.filter((row) => !isOn(row)).length;
      allText.textContent =
        '表示していない' +
        hidden.length +
        '件も、まとめて処理する' +
        (hinted ? '（うち' + hinted + '件は対象外）' : '');
      const left = rows.length + data.rest - target.length;
      rest.textContent = left
        ? (all.checked ? '一度に処理できる件数を超えた' : '表示していない') +
          left +
          '件は変わらず、候補に残ります。'
        : '';
      rest.hidden = !left;
      mark();
    }
    all.onchange = () => {
      memory.all = all.checked;
      count();
    };
    function item(row) {
      const node = el('li');
      const line = el('label', undefined, 'requirement-choice');
      const input = el('input');
      input.type = 'checkbox';
      input.value = row.key;
      input.checked = isOn(row);
      input.onchange = () => {
        choose(row, input.checked);
        count();
      };
      boxes.push({ input, row });
      const text = el('span', row.text, 'requirement-text');
      line.append(input, el('small', rowsText(row.lines)), text);
      node.append(line);
      if (row.marks?.length) node.append(el('small', '行の番号 ' + marksText(row.marks)));
      if (row.hint)
        node.append(
          el('small', row.hint + 'のようです。要件なら、チェックを付けてください。', 'attention'),
        );
      if (row.duplicate)
        node.append(
          el(
            'small',
            '同じ番号の行がほかにもあります。番号が使われていれば、別の番号を付けます。',
            'attention',
          ),
        );
      if (row.unclear) node.append(el('small', '未定や要確認の言葉があります。', 'attention'));
      return node;
    }
    const [list, more] = listed('candidates', rows, item);
    const next = more.onclick;
    more.onclick = () => {
      next();
      count();
    };
    const every = (checked) => () => {
      for (const { input, row } of boxes) {
        input.checked = checked;
        choose(row, checked);
      }
      count();
    };
    const pickers = el('div', undefined, 'actions');
    pickers.append(
      button('表示中をすべて選ぶ', every(true)),
      button('表示中の選択をすべて外す', every(false)),
    );
    const actions = el('div', undefined, 'actions');
    actions.append(save);
    const result = status();
    form.append(pickers, list, more);
    if (rows.length > boxes.length) form.append(allLine);
    form.append(rest, signerNote(document, data.signer), actions, result);
    count();
    form.onsubmit = (event) => {
      event.preventDefault();
      const target = sending();
      const keysOf = (on) => target.filter((row) => isOn(row) === on).map(({ key }) => key);
      const [confirm, exclude] = [keysOf(true), keysOf(false)];
      const text = () => {
        const left = data.candidates.length + data.rest;
        return [
          confirm.length && confirm.length + '件を確定しました。',
          exclude.length && exclude.length + '件を対象外にしました。',
          left && '候補がまだ' + left + '件残っています。',
        ]
          .filter(Boolean)
          .join('');
      };
      return send(
        { action: 'confirm', confirm, exclude },
        result,
        { group: 'candidates', text },
        () => {
          for (const { key } of target) choices.delete(key);
          delete pages.candidates;
          memory.all = false;
        },
      );
    };
    return form;
  }

  // 1件の行。見出しに番号、続けて文と位置、最後に操作と結果を置く。
  function entry(row, name) {
    const node = el('li');
    node.dataset.id = row.id;
    const head = el('strong', name);
    head.tabIndex = -1;
    // 番号と同じ文字で始まる文は、番号を二重に示さない。
    const own = row.text?.startsWith(name) ? row.text.slice(name.length) : row.text;
    const text = el(
      'span',
      own?.replace(/^[\s:：/]+/, '') ?? '文は消しました。',
      'requirement-text',
    );
    node.append(head, ' ', text);
    const actions = el('div', undefined, 'actions');
    const result = status();
    const label = (text, click, className) => {
      const b = button(text, click, className);
      b.setAttribute('aria-label', name + 'を' + text);
      return b;
    };
    return { node, actions, result, label };
  }
  function history(row) {
    const [latest] = row.history;
    const lines = row.history.map(
      (line) =>
        operated(line) +
        '　' +
        signedText(line) +
        (line.before === undefined
          ? ''
          : '　前の文：' + (line.before === null ? '消しました' : line.before)),
    );
    return [
      el('p', operated(latest) + '日時　' + signedText(latest), 'signed'),
      ...(lines.length > 1 ? [folds(signedList(document, 'これまでの操作', lines), row.id)] : []),
    ];
  }
  // 表の番号の列や「1.」の番号。文には含めず、別に示す。
  function marksNote(row) {
    if (row.nowMarks)
      return [
        el(
          'small',
          '行の番号 ' +
            marksText(row.marks) +
            ' → ' +
            marksText(row.nowMarks) +
            (row.state === 'same' ? '（行の追加や移動による連番のずれとみなしています）' : ''),
          row.state === 'same' ? undefined : 'attention',
        ),
      ];
    return row.marks?.length ? [el('small', '行の番号 ' + marksText(row.marks))] : [];
  }
  const numberNote = (row) =>
    row.code && row.code.toUpperCase() !== row.number?.toUpperCase()
      ? [el('small', '仕様書の番号は ' + row.code + ' です。')]
      : [];

  // 選択肢は多いことがあるため、1度だけ作って写す。
  function targets() {
    const group = el('optgroup');
    group.label = 'ほかの候補（行の順）';
    const known = new Map();
    for (const row of data.candidates) {
      const option = el('option', short(row.text) + '（' + rowsText(row.lines) + '）');
      option.value = row.key;
      known.set(row.key, option);
      group.append(option);
    }
    // 番号が同じ要件の「今の文」になっている行。番号の入れ替えでは、ここから選ぶ。
    const taken = (data.held ?? []).map((row) => {
      const option = el('option', short(row.text) + '（' + rowsText(row.lines) + '）');
      option.value = row.key;
      return { option, number: row.number };
    });
    return { group, known, taken };
  }
  const settleNumbers = (rows, result, at) =>
    send({ action: 'renumber', ids: rows.map(({ id }) => id) }, result, {
      group: 'review',
      at,
      text:
        rows.length > 1
          ? '番号だけが変わった' + rows.length + '件を、今の行の番号で確定し直しました。'
          : rows[0].number + 'を、今の行の番号で確定し直しました。',
    });
  function renumberAll(review) {
    const rows = review.filter(({ state }) => state === 'renumbered');
    if (rows.length < 2) return [];
    const result = status();
    const actions = el('div', undefined, 'actions');
    actions.append(
      button('番号だけが変わった' + rows.length + '件を、まとめて確定し直す', () =>
        settleNumbers(rows, result),
      ),
    );
    return [actions, result];
  }
  function reviewItem(row, { group, known, taken }, at) {
    const { picks } = draft();
    const changed = row.state === 'changed';
    const { node, actions, result, label } = entry(row, row.number);
    if (row.state === 'renumbered') {
      node.append(
        el('p', '文は同じですが、行の番号が変わりました。', 'attention'),
        ...marksNote(row),
        el('small', rowsText(row.lines)),
        el('small', '別の要件に変わったときは取り下げます。'),
        ...history(row),
      );
      actions.append(
        label('今の番号で確定し直す', () => settleNumbers([row], result, at)),
        withdrawal(row, label, result, 'review', at),
      );
      node.append(actions, result);
      return node;
    }
    const twins = row.twins ?? [];
    // 番号が同じ行の文が別の要件の文らしいときは、初めから選ばない。
    const doubt = changed && !!(twins.length || row.owner);
    node.append(
      el(
        'p',
        changed ? '番号が同じ行の文が変わりました。' : '対応する文がありません。',
        'attention',
      ),
      ...(twins.length
        ? [
            el(
              'p',
              '行頭の番号を除くと同じ文の行があります。番号だけが変わったときは、その行を選んでください。',
              'attention',
            ),
          ]
        : []),
      ...(row.owner
        ? [
            el(
              'p',
              '番号が同じ行の今の文は、' + row.owner + 'の文と、行頭の番号を除いて同じです。',
              'attention',
            ),
          ]
        : []),
      ...numberNote(row),
      ...marksNote(row),
    );
    const select = el('select');
    const save = label(changed ? '選んだ文で確定し直す' : '引き継ぐ', () => {
      if (!select.value) {
        result.textContent = '引き継ぎ先の文を選んでください。';
        return select.focus();
      }
      return send(
        { action: 'carry', id: row.id, key: select.value },
        result,
        {
          group: 'review',
          at,
          text: row.number + 'を、選んだ文で確定しました。番号は変わりません。',
        },
        () => picks.delete(row.id),
      );
    });
    if (changed) {
      const now = el('p', '今の文（' + rowsText(row.now.lines) + '）　');
      now.append(el('span', row.now.text, 'requirement-text'));
      node.append(now);
    }
    const listed = new Set(twins.map(({ key }) => key));
    const others = taken.filter(({ option }) => option.value !== row.now?.key);
    if (changed || known.size || twins.length || others.length) {
      if (!changed || doubt) {
        const none = el('option', '選んでください');
        none.value = '';
        select.append(none);
      }
      const add = (name, options) => {
        const rest = options.filter(({ value }) => !listed.has(value));
        if (!rest.length) return;
        const place = el('optgroup');
        place.label = name;
        place.append(...rest.map((option) => option.cloneNode(true)));
        select.append(place);
      };
      if (twins.length) {
        const place = el('optgroup');
        place.label = '番号を除くと同じ文の行';
        for (const twin of twins) {
          const option = el('option', short(twin.text) + '（' + rowsText(twin.lines) + '）');
          option.value = twin.key;
          place.append(option);
        }
        select.append(place);
      }
      if (changed) {
        const now = el(
          'option',
          '番号が同じ行：' + short(row.now.text) + '（' + rowsText(row.now.lines) + '）',
        );
        now.value = row.now.key;
        select.append(now);
      }
      const near = (row.near ?? []).filter((key) => known.has(key));
      add(
        '近い位置の候補',
        near.map((key) => known.get(key)),
      );
      add(
        'ほかの要件と番号が同じ行',
        others.map(({ option }) => option),
      );
      for (const key of near) listed.add(key);
      if ([...known.keys()].some((key) => !listed.has(key))) {
        const rest = group.cloneNode(true);
        for (const option of [...rest.children]) if (listed.has(option.value)) option.remove();
        select.append(rest);
      }
      const initial = changed && !doubt ? row.now.key : '';
      select.value = picks.get(row.id) ?? initial;
      // 選んでいた候補がなくなれば、別の候補を選んだことにしない。
      if (select.selectedIndex < 0) {
        select.value = initial;
        picks.delete(row.id);
      }
      select.onchange = () => {
        if (select.value === initial) picks.delete(row.id);
        else picks.set(row.id, select.value);
        mark();
      };
      const caption = el('label', '引き継ぎ先', 'requirement-target');
      caption.append(select);
      select.setAttribute('aria-label', row.number + 'の引き継ぎ先');
      node.append(caption);
      actions.append(save);
    } else node.append(el('p', '引き継げる候補がありません。'));
    actions.append(withdrawal(row, label, result, 'review', at));
    node.append(
      el('small', '別の要件に変わったときは取り下げます。新しい文は、候補から確定します。'),
      ...history(row),
      actions,
      result,
    );
    return node;
  }
  const withdrawal = (row, label, result, group, at) =>
    label('取り下げ', () =>
      send({ action: 'withdraw', id: row.id }, result, {
        group,
        at,
        text: row.number + 'を取り下げました。下の「取り下げ」から戻せます。',
      }),
    );

  function confirmedItem(row, at) {
    const { node, actions, result, label } = entry(row, row.number);
    const state = {
      changed: '文が変わりました（上の「要確認」で確かめてください）',
      missing: '対応する文がありません（上の「要確認」で確かめてください）',
      renumbered: '行の番号が変わりました（上の「要確認」で確かめてください）',
    }[row.state];
    if (state) node.append(el('small', state, 'attention'));
    else if (row.lines.length) node.append(el('small', rowsText(row.lines)));
    node.append(...numberNote(row), ...marksNote(row), ...history(row));
    // 要確認の要件は、上の欄で文を見比べてから取り下げる。
    if (data.readable && !state) actions.append(withdrawal(row, label, result, 'confirmed', at));
    node.append(actions, result);
    return node;
  }

  function excludedItem(row, at) {
    const { node, actions, result, label } = entry(row, '対象外');
    node.append(
      el('small', row.present ? rowsText(row.lines) : '今の仕様書にこの文はありません。'),
      ...history(row),
    );
    if (data.readable)
      actions.append(
        label('候補に戻す', () =>
          send({ action: 'restore', id: row.id }, result, {
            group: 'excluded',
            at,
            text: row.present
              ? '候補に戻しました。'
              : '対象外の記録を消しました。同じ文を書くと、候補に出ます。',
          }),
        ),
      );
    actions
      .querySelector('button')
      ?.setAttribute('aria-label', '「' + short(row.text ?? '') + '」を候補に戻す');
    node.append(actions, result);
    return node;
  }

  function withdrawnItem(row, at) {
    const { node, actions, result, label } = entry(row, row.number);
    if (row.present)
      node.append(el('small', '仕様書には、この文が残っています（' + rowsText(row.lines) + '）。'));
    node.append(...history(row));
    const place = el('div');
    if (data.readable && row.text === null) {
      if (row.present)
        actions.append(
          label('仕様書の文で確定に戻す', () =>
            send({ action: 'restore', id: row.id }, result, {
              group: 'withdrawn',
              at,
              text: row.number + 'を、仕様書の今の文で確定に戻しました。',
            }),
          ),
        );
      else
        node.append(
          el('small', '同じ文を仕様書に書くと、確定に戻せます。別の文は候補から確定します。'),
        );
    }
    if (data.readable && row.text !== null) {
      const ask = label('文を消す', () => {
        actions.hidden = true;
        const box = el('div', undefined, 'version-question');
        box.setAttribute('role', 'group');
        box.setAttribute('aria-label', row.number + 'の文を消しますか？');
        const question = el('h4', row.number + 'の文を消しますか？');
        question.tabIndex = -1;
        box.append(
          question,
          el(
            'p',
            '誤って書いた値などを、この要件の記録から消します。これまでの操作に残る前の文も消します。消した文は元に戻せません。番号、日時、照合用の値（SHA-256）は残ります。',
          ),
          el(
            'p',
            '同じ文が仕様書に残っていても、候補には出ません。もう一度要件にするときは、仕様書に同じ文がある間に「仕様書の文で確定に戻す」を押します。',
          ),
          el(
            'p',
            '同じ値は、仕様書、過去の版、自動で作ったタスク、以前の控え、データベースのファイルの空き領域などに残ることがあります。漏れて困る値は、発行元で無効にするか変更してください。',
          ),
          button(
            '文を消す',
            () =>
              send({ action: 'erase', id: row.id }, result, {
                group: 'withdrawn',
                at,
                text: row.number + 'の文を消しました。',
              }),
            'danger',
          ),
          button('やめる', () => {
            place.replaceChildren();
            actions.hidden = false;
            ask.focus();
          }),
        );
        place.replaceChildren(box);
        question.focus();
      });
      actions.append(
        label('確定に戻す', () =>
          send({ action: 'restore', id: row.id }, result, {
            group: 'withdrawn',
            at,
            text: row.number + 'を確定に戻しました。',
          }),
        ),
        ask,
      );
    }
    node.append(actions, place, result);
    return node;
  }

  const ready = (async () => {
    if ((await load(wanted)) || !wanted || closed) return;
    // 古いリンクの仕様書がなければ、理由を残して一覧を出す。
    const reason = message.textContent;
    wanted = null;
    if (await load()) message.textContent = reason;
  })();
  return { ready, close: () => (closed = true) };
}

// 対応表の処理とは分け、タブを開いたときだけ読み込む。
const root = document.getElementById('requirements');
const nav = document.getElementById('app-nav')?.dataset;
let mounted;
function open() {
  if (document.body.dataset.view !== 'requirements' || nav.projectState !== 'ready') return;
  const projectId = nav.activeProjectId;
  // 別の画面から戻っただけでは作り直さず、選択を残す。
  if (mounted?.projectId === (projectId ?? '')) return;
  mounted?.close();
  root.removeAttribute('data-unsaved');
  if (!projectId) {
    mounted = { projectId: '', close: () => {} };
    return root.replaceChildren(
      Object.assign(el('h2', '要件の一覧'), { id: 'requirements-title' }),
      el('p', '作業中の案件を選ぶと、要件の一覧を表示します。'),
    );
  }
  mounted = { projectId, ...mountRequirements(root, projectId) };
}
if (root && nav) {
  document.addEventListener('ach:project-state', open);
  document.addEventListener('ach:screen', open);
  document.defaultView.addEventListener('beforeunload', (event) => {
    if (root.hasAttribute('data-unsaved')) event.preventDefault();
  });
  open();
}
