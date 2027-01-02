import { createFold, reveal, savedFold } from '/static/shared/fold.js';
import { el } from '/static/utils/dom.js';
import { button } from '/static/pages/design/versions.js';

const foldName = 'design-required-materials';
const adding = 'new';
const ok = '確認済み';

// 工程ごとに必要な資料の一覧。足りなくても作業は止めず、工程確認に不足を示すだけにする。
// post と load は「基準の版」の画面と同じ通信を使い、結果は操作した場所の中に示す。
// label は資料の種類と名前を、isBusy は通信中かどうかを返す。
export function requiredMaterials({ post, load, label, isBusy }) {
  let data;
  // 空の一覧は、機能に気づけるよう、ほかの案件で閉じていても開いておく。
  const name = () => (data && !data.required.rows.length ? foldName + '-empty' : foldName);
  const fold = createFold(name, '必要な資料', { heading: 'h2', initial: false });
  const body = el('div');
  fold.element.id = 'required-materials';
  fold.element.append(
    el(
      'p',
      '工程ごとに必要な資料の名前を並べ、登録した資料を割り当てます。足りないものは、タスク一覧の「工程確認」に「不足」と示します。足りなくても、判定と作業は止まりません。',
    ),
    body,
  );
  // 書きかけの入力。一覧を作り直しても残し、保存したか「やめる」を押したときだけ捨てる。
  // base は開いた時の値、edits は利用者が変えた欄、conflicts は別の画面でも変わった欄。
  const drafts = new Map();
  const opened = (base) => ({ base, edits: {}, conflicts: new Set() });
  const blank = (phase) => opened({ phase, title: '', documentId: null });
  const valuesOf = ({ phase, title, documentId }) => ({ phase, title, documentId });
  const current = ({ base, edits }) => ({ ...base, ...edits });

  // 一覧を受け取ったら、触っていない欄を最新の値にする。利用者が変えた欄は残す。
  function take(next) {
    data = next;
    for (const row of data.required.rows) {
      const draft = drafts.get(row.id);
      if (!draft) continue;
      const { base, edits, conflicts } = draft;
      for (const key of Object.keys(edits))
        if (edits[key] === row[key]) {
          delete edits[key];
          conflicts.delete(key);
        } else if (base[key] !== row[key]) conflicts.add(key);
      draft.base = valuesOf(row);
    }
  }

  const phaseName = (key) => data.required.phases.find((phase) => phase.key === key)?.name ?? '';
  const material = (id) => data.materials.rows.find((row) => row.id === id);

  function status(text) {
    const node = el('p', text);
    node.setAttribute('role', 'status');
    node.tabIndex = -1;
    return node;
  }

  // notice は、操作した行か、行がなくなったときは追加の欄に示す結果。
  function render(notice) {
    const { rows, unreadable } = data.required;
    const lacking = ['不足', '未確認'].flatMap((state) => {
      const count = rows.filter((row) => row.state === state).length;
      return count ? [state + ' ' + count + '件'] : [];
    });
    fold.count.textContent = rows.length + '件';
    fold.note.textContent = lacking.join('・');
    fold.note.classList.toggle('attention', lacking.length > 0);
    body.replaceChildren();
    if (unreadable)
      body.append(
        el(
          'p',
          '読めない必要な資料の記録が' +
            unreadable +
            '件あります。消さずに残し、下の表示には含めていません。',
          'attention',
        ),
      );
    for (const { key, name } of data.required.phases) {
      const found = rows.filter((row) => row.phase === key);
      if (!found.length) continue;
      const list = el('ul');
      for (const row of found) list.append(line(row, notice));
      body.append(el('h3', name), list);
    }
    // 別の画面で外された資料に書きかけがあれば、足し直せる形で残す。
    for (const key of drafts.keys())
      if (key !== adding && !rows.some((row) => row.id === key)) body.append(form(key));
    const result = status(notice?.id === adding ? notice.text : undefined);
    if (drafts.has(adding)) body.append(form(adding));
    else {
      const open = button('＋ 必要な資料を足す', () => {
        drafts.set(adding, blank(data.required.phases[0].key));
        render();
        body.querySelector('[data-key="' + adding + '"] input').focus();
      });
      open.dataset.add = '';
      body.append(open);
    }
    body.append(result);
    if (notice?.id === adding) result.dataset.notice = '';
  }

  function line(row, notice) {
    const node = el('li');
    node.dataset.need = row.id;
    const state = el('span', row.state, 'version-state');
    state.classList.toggle('attention', row.state !== ok);
    const found = material(row.documentId);
    node.append(
      el('strong', row.title),
      ' ',
      state,
      el('small', row.state === ok && found ? label(found) : row.reason),
    );
    if (row.advice) node.append(el('small', row.advice));
    if (drafts.has(row.id)) node.append(form(row.id, row));
    else {
      const edit = button('直す', () => {
        drafts.set(row.id, opened(valuesOf(row)));
        render();
        body.querySelector('[data-key="' + row.id + '"] select[name="document"]').focus();
      });
      edit.dataset.edit = row.id;
      edit.setAttribute('aria-label', '「' + row.title + '」を直す');
      node.append(edit);
    }
    if (notice?.id === row.id) {
      const result = status(notice.text);
      result.dataset.notice = '';
      node.append(result);
    }
    return node;
  }

  function choice(name, options, value, change) {
    const select = el('select');
    select.name = name;
    for (const [key, text] of options) {
      const option = el('option', text);
      option.value = key;
      select.append(option);
    }
    select.value = value;
    select.onchange = () => change(select.value);
    return select;
  }
  function field(text, control) {
    const caption = el('label', text);
    caption.append(control);
    return caption;
  }

  function form(key, row) {
    const draft = drafts.get(key);
    const value = current(draft);
    const change = (name, next) => {
      if (next === draft.base[name]) {
        delete draft.edits[name];
        draft.conflicts.delete(name);
      } else draft.edits[name] = next;
    };
    const node = el('form', undefined, 'baseline-form');
    node.dataset.key = key;
    node.autocomplete = 'off';
    node.noValidate = true;
    node.setAttribute('aria-label', row ? '「' + row.title + '」を直す' : '必要な資料を足す');
    if (!row && key !== adding)
      node.append(
        el(
          'p',
          'この資料は、別の画面で一覧から外されました。書きかけの内容を残しています。足し直すか、「やめる」を押してください。',
          'attention',
        ),
      );
    const title = el('input');
    title.name = 'title';
    title.maxLength = data.required.titleLimit;
    title.value = value.title;
    title.oninput = () => change('title', title.value);
    const options = data.materials.rows
      .filter((item) => item.readable)
      .map((item) => [item.id, label(item)]);
    // 割り当てた資料が選べなくなっていても、名前や工程だけを直せるように残す。
    const lostName = (id) => {
      const lost = material(id);
      return lost ? label(lost) + '（本文を読めない）' : '今の割り当て（一覧にない資料）';
    };
    for (const id of new Set([draft.base.documentId, value.documentId]))
      if (id && !options.some(([known]) => known === id)) options.unshift([id, lostName(id)]);
    const save = el('button', row ? '保存' : '一覧に足す', 'primary');
    const actions = el('div', undefined, 'actions');
    const result = status();
    actions.append(save);
    if (row)
      actions.append(
        button('一覧から外す', () =>
          send(
            { action: 'unrequire', id: row.id, revision: row.revision },
            { id: adding, text: '「' + row.title + '」を一覧から外しました。資料は残っています。' },
          ),
        ),
      );
    actions.append(
      button('やめる', () => {
        drafts.delete(key);
        render();
        body.querySelector(row ? '[data-edit="' + row.id + '"]' : '[data-add]')?.focus();
      }),
    );
    node.append(
      field(
        '工程',
        choice(
          'phase',
          data.required.phases.map((phase) => [phase.key, phase.name]),
          value.phase,
          (next) => change('phase', next),
        ),
      ),
      field('資料の名前（例　画面設計書、テスト計画書）', title),
      field(
        '割り当てる資料',
        choice(
          'document',
          [['', '割り当てない（不足と示す）'], ...options],
          value.documentId ?? '',
          (next) => change('documentId', next || null),
        ),
      ),
    );
    if (draft.conflicts.size) {
      const shown = {
        phase: () => '工程は' + phaseName(draft.base.phase),
        title: () => '名前は「' + draft.base.title + '」',
        documentId: () =>
          '割り当ては' + (options.find(([id]) => id === draft.base.documentId)?.[1] ?? 'なし'),
      };
      node.append(
        el(
          'p',
          '変えた欄が、別の画面でも変わりました。今の値：' +
            Object.keys(shown)
              .filter((name) => draft.conflicts.has(name))
              .map((name) => shown[name]())
              .join('、') +
            '。このまま保存すると、入力した値に置き換わります。',
          'attention',
        ),
      );
    }
    node.append(actions, result);

    async function send(fields, notice) {
      if (isBusy()) return;
      const done = await post(fields, result);
      if (!done) return fail();
      drafts.delete(key);
      take(done);
      // 続けて足せるよう、工程を残した空の欄を開いておく。
      if (!row && key === adding) drafts.set(adding, blank(current(draft).phase));
      render({ id: notice.id ?? done.done, text: notice.text });
      const shown = body.querySelector('[data-notice]');
      reveal(shown);
      shown.focus();
    }
    // 古い一覧のまま同じ操作を繰り返させない。入力は残す。
    function fail() {
      if (!actions.querySelector('[data-reload]')) {
        const again = button('一覧を読み込み直す', async () => {
          if (isBusy()) return;
          if (!(await load(result))) return result.focus();
          const place = body.querySelector('[data-key="' + key + '"] [role="status"]');
          if (!place) return;
          place.textContent =
            '一覧を最新の内容にしました。' +
            (drafts.get(key).conflicts.size
              ? '別の画面と食い違う欄の今の値を、上に示しています。'
              : '変えた欄の入力は残しています。');
          place.scrollIntoView?.({ block: 'center' });
          place.focus({ preventScroll: true });
        });
        again.dataset.reload = '';
        actions.append(again);
      }
      result.focus();
    }
    node.onsubmit = (event) => {
      event.preventDefault();
      if (isBusy()) return;
      const fields = current(draft);
      if (!fields.title.trim()) {
        result.textContent = '資料の名前を入力してください。';
        return result.focus();
      }
      const text = '「' + fields.title.trim() + '」（' + phaseName(fields.phase) + '）を';
      send(
        {
          action: 'require',
          ...(row ? { id: row.id, revision: row.revision } : {}),
          ...fields,
        },
        { text: text + (row ? '保存しました。' : '足しました。') },
      );
    };
    return node;
  }

  return {
    element: fold.element,
    show(next) {
      const first = !data;
      take(next);
      render();
      // 空の一覧と足りない資料があれば開いておく。利用者が選んだ開閉があれば、そちらを使う。
      const { rows } = data.required;
      if (first) fold.element.open = savedFold(name(), !rows.length || !!fold.note.textContent);
    },
    // 工程確認から移ってきたときは、閉じた記録があっても開き、対象の行へ移る。
    reach(id) {
      fold.element.open = true;
      const row = [...body.querySelectorAll('li')].find((node) => node.dataset.need === id);
      const place = row?.querySelector('button') ?? fold.element.querySelector('summary');
      (row ?? place).scrollIntoView?.({ block: 'center' });
      place.focus({ preventScroll: true });
    },
  };
}
