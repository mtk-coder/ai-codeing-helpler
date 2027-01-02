import { createFold, entryFolds, reveal } from '/static/shared/fold.js';
import { signedText, signerNote } from '/static/shared/signoff.js';
import { el } from '/static/utils/dom.js';
import {
  button,
  erasedText,
  paged,
  residue,
  showLines,
  usedText,
} from '/static/pages/design/versions.js';

const types = {
  SPEC: '仕様書',
  DESIGN: '設計書',
  FLOW: 'フロー図',
  SEQ: 'シーケンス図',
  CLASS: 'クラス図',
};
const diagrams = {
  usecase: 'ユースケース図',
  class: 'クラス図',
  object: 'オブジェクト図',
  sequence: 'シーケンス図',
  activity: 'アクティビティ図',
  state: 'ステートマシン図',
  component: 'コンポーネント図',
  deployment: '配置図',
};
const typeName = ({ type, kind }) =>
  type === 'UML' ? (diagrams[kind] ? diagrams[kind] + '（UML）' : 'UML の図') : types[type];
const label = (row) => (typeName(row) ?? '資料') + '「' + (row.title || '名前なし') + '」';
const states = {
  changed: '変更あり',
  deleted: '削除済み',
  unknown: '確かめられない',
  added: '基準の後に追加',
  same: '変更なし',
};
const step = 20;
const nonfunctional = 'nonfunctional';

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
}
function today() {
  const date = new Date();
  const two = (n) => String(n).padStart(2, '0');
  return [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('-');
}

// 合意した時点の資料の組を固定し、後の変更と比べる。結果は、操作した場所の中に示す。
// verify は、画面を開いたときの案件が今も作業対象かを照合する。
export async function mountBaselines(root, projectId, api, verify) {
  const title = el('h2', '基準の版');
  title.id = 'baselines-title';
  const message = status();
  const body = el('div');
  root.replaceChildren(
    title,
    el(
      'p',
      '合意した時点の資料の組に名前を付けて残し、後の変更と比べます。固定した後も、資料はそのまま直せます。',
    ),
    message,
    body,
  );
  const folds = entryFolds();
  const draft = { open: false, title: '', off: new Set() };
  let data,
    busy = false;

  async function request(path, options, text, place) {
    busy = true;
    body.inert = true;
    place.textContent = text;
    try {
      if (options.method && !(await verify())) {
        place.textContent =
          '作業対象を確認できないため、保存していません。もう一度押してください。';
        return;
      }
      const result = await api(path, { cache: 'no-store', ...options });
      place.textContent = '';
      return result;
    } catch (error) {
      if (!options.method) place.textContent = '読み込めませんでした。' + error.message;
      else
        place.textContent = [400, 409, 413].includes(error.status)
          ? '保存していません。' + error.message
          : '結果を確認できません。一覧を読み込み直して、保存されたかを確かめてください。';
    } finally {
      busy = false;
      body.inert = false;
    }
  }
  const post = (fields, place) =>
    request(
      '/api/baselines',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, ...fields }),
      },
      '処理しています。',
      place,
    );

  async function load() {
    const path = '/api/baselines?' + new URLSearchParams({ projectId });
    const found = await request(path, {}, '基準の版を読み込んでいます。', message);
    if (!found) {
      if (!data) body.replaceChildren(button('一覧を読み込み直す', reload));
      return false;
    }
    data = found;
    render();
    return true;
  }
  async function reload() {
    if (busy) return;
    if (await load()) message.textContent = '一覧を最新の内容にしました。';
    message.focus();
  }
  // 古い一覧のまま同じ操作を繰り返させない。入力は残す。
  function fail(place, actions) {
    if (!actions.querySelector('[data-reload]')) {
      const again = button('一覧を読み込み直す', reload);
      again.dataset.reload = '';
      actions.append(again);
    }
    place.focus();
  }

  function render(notice) {
    const open = el('div', undefined, 'actions');
    const create = button('＋ 今の資料で基準の版を作る', () => {
      draft.open = true;
      render();
      body.querySelector('form input').focus();
    });
    create.className = 'primary';
    create.disabled = !data.materials.rows.some((row) => row.readable);
    open.append(create, button('一覧を読み込み直す', reload));
    body.replaceChildren();
    if (draft.open && !create.disabled) body.append(creation());
    else body.append(open);
    if (create.disabled)
      body.append(el('p', '資料がまだありません。設計資料を登録すると、基準の版を作れます。'));
    if (data.unreadable)
      body.append(
        el(
          'p',
          '読めない基準の版の記録が' +
            data.unreadable +
            '件あります。使っていた本文が分からないため、過去の版を自動では消さずに残しています。',
          'attention',
        ),
      );
    const list = el('div', undefined, 'baseline-list');
    const { more, next } = paged(data.baselines, step, (row) => entry(row, notice), '件');
    const add = () => {
      const nodes = next();
      list.append(...nodes);
      return nodes;
    };
    more.onclick = () => add()[0].querySelector('summary').focus();
    add();
    while (notice && !list.querySelector('[data-notice]') && !more.hidden) add();
    if (!data.baselines.length) list.append(el('p', '基準の版はまだありません。'));
    body.append(list, more);
  }

  function creation() {
    const form = el('form', undefined, 'baseline-form');
    form.autocomplete = 'off';
    form.noValidate = true;
    form.setAttribute('aria-label', '基準の版を作る');
    const name = el('input');
    name.maxLength = data.titleLimit;
    const used = new Set(data.baselines.map((row) => row.title));
    const initial = '基準の版 ' + today();
    let free = initial;
    for (let n = 2; used.has(free); n++) free = initial + '（' + n + '）';
    name.defaultValue = free;
    if (draft.title) name.value = draft.title;
    name.oninput = () => (draft.title = name.value);
    const caption = el('label', '名前（例　要件定義、基本設計）');
    caption.append(name);

    const fold = createFold('design-baseline-materials', '固定する資料');
    const boxes = data.materials.rows.map((row) => {
      const line = el('label');
      const input = el('input');
      input.type = 'checkbox';
      input.value = row.id;
      input.disabled = !row.readable;
      input.checked = row.readable && !draft.off.has(row.id);
      input.onchange = () => {
        if (input.checked) draft.off.delete(row.id);
        else draft.off.add(row.id);
        count();
      };
      line.append(input, label(row) + (row.readable ? '' : '　本文を読めないため選べません'));
      return { input, line };
    });
    const picked = () => boxes.filter(({ input }) => input.checked).map(({ input }) => input.value);
    const count = () =>
      (fold.count.textContent = picked().length + ' / ' + boxes.length + '件を選択');
    const all = (checked) => () => {
      for (const { input } of boxes)
        if (!input.disabled && input.checked !== checked) {
          input.checked = checked;
          input.onchange();
        }
    };
    count();
    const both = el('div', undefined, 'actions');
    both.append(button('すべて選ぶ', all(true)), button('選択をすべて外す', all(false)));
    fold.element.append(both, ...boxes.map(({ line }) => line));

    const save = el('button', '固定する', 'primary');
    const actions = el('div', undefined, 'actions');
    actions.append(
      save,
      button('やめる', () => {
        Object.assign(draft, { open: false, title: '', off: new Set() });
        render();
        body.querySelector('button').focus();
      }),
    );
    const result = status();
    form.append(
      caption,
      fold.element,
      el('p', '非機能要件の今の入力も、一緒に残します。'),
      signerNote(document, data.signer),
      actions,
      result,
    );
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (busy) return;
      const ids = picked();
      if (!name.value.trim() || !ids.length) {
        result.textContent = ids.length
          ? '名前を入力してください。'
          : '固定する資料を1件以上選んでください。';
        return result.focus();
      }
      const { revision } = data.materials;
      const made = await post({ action: 'create', title: name.value, revision, ids }, result);
      if (!made) return fail(result, actions);
      data = made;
      Object.assign(draft, { open: false, title: '', off: new Set() });
      finish({ id: made.done, text: '今の資料を固定しました。この後の変更は、ここに示します。' });
    };
    return form;
  }

  function finish(notice) {
    render(notice);
    show(body.querySelector('[data-notice]'));
  }

  const changesOf = (row) => {
    const rows = [
      ...row.items.map((item) => ({ ...item, label: label(item), item: item.id })),
      { ...row.nonfunctional, label: '非機能要件', item: nonfunctional },
      ...row.added.map((item) => ({ state: 'added', label: label(item), item: item.id })),
    ];
    return Object.entries(states).map(([state, text]) => ({
      state,
      text,
      rows: rows.filter((other) => (other.state ?? 'same') === state),
    }));
  };

  function entry(row, notice) {
    const details = el('details', undefined, 'baseline');
    const summary = el('summary');
    const groups = changesOf(row);
    const changed = groups.filter(({ state, rows }) => state !== 'same' && rows.length);
    summary.append(el('h3', row.title || '名前なし', 'fold-title'));
    const badge = row.released ? '解除済み' : row.current ? '比較の相手' : '';
    if (badge) summary.append(el('span', badge, 'version-state'));
    summary.append(el('span', '資料 ' + row.items.length + '件', 'fold-count'));
    const note = el(
      'span',
      row.released
        ? ''
        : changed.map(({ text, rows }) => text + ' ' + rows.length + '件').join('・') || '変更なし',
      'fold-note',
    );
    if (changed.length) note.classList.add('attention');
    summary.append(note);
    details.append(summary);
    folds(details, row.id, row.current);

    const result = status();
    if (notice?.id === row.id) {
      result.dataset.notice = '';
      result.textContent = notice.text;
    }
    details.append(el('p', '固定した日時　' + signedText(row), 'signed'), result);
    if (row.released) {
      details.append(
        el('p', '解除した日時　' + signedText(row.released), 'signed'),
        el('p', '解除した理由　' + (row.released.reason || '記録なし'), 'baseline-reason'),
        el('p', '解除したため、今の資料とは比べません。固定した内容は、下から見られます。'),
      );
    }
    if (row.damaged)
      details.append(
        el(
          'p',
          'この記録の一部を読めません。読める分だけを示しています。過去の版は自動では消さずに残しています。',
          'attention',
        ),
      );
    for (const { state, text, rows } of groups) {
      if (!rows.length) continue;
      const list = el('ul');
      const { more, next } = paged(rows, step, (item) => line(row, item), '件');
      const add = () => {
        const nodes = next();
        list.append(...nodes);
        return nodes;
      };
      more.onclick = () => add()[0].querySelector('button, strong').focus();
      add();
      if (state !== 'same') {
        details.append(list, more);
        continue;
      }
      // 変更を見落とさないよう、変更なしの分は閉じておく。開閉は版ごとに覚える。
      const fold = el('details');
      const head = el('summary');
      head.append(
        el('span', row.released ? '固定した内容' : text, 'fold-title'),
        el('span', rows.length + '件', 'fold-count'),
      );
      fold.append(head, list, more);
      details.append(folds(fold, row.id + ' same'));
    }
    if (row.others.length)
      details.append(
        el(
          'p',
          '固定した時に選ばなかった資料 ' +
            row.others.length +
            '件　' +
            row.others.slice(0, step).map(label).join('、') +
            (row.others.length > step ? ' ほか' : ''),
          'signed',
        ),
      );
    if (!row.released) details.append(release(row));
    return details;
  }

  function release(row) {
    const box = el('div');
    const open = button('解除', () => {
      const form = el('form', undefined, 'baseline-form');
      form.noValidate = true;
      const reason = el('textarea');
      reason.rows = 2;
      reason.maxLength = data.reasonLimit;
      const caption = el('label', '解除する理由');
      caption.append(reason);
      const actions = el('div', undefined, 'actions');
      actions.append(
        el('button', '解除する', 'danger'),
        button('やめる', () => {
          box.replaceChildren(open);
          open.focus();
        }),
      );
      const result = status();
      form.append(
        caption,
        el('p', '比較の対象から外します。記録と固定した本文は残ります。解除は取り消せません。'),
        signerNote(document, data.signer),
        actions,
        result,
      );
      form.onsubmit = async (event) => {
        event.preventDefault();
        if (busy) return;
        if (!reason.value.trim()) {
          result.textContent = '解除する理由を入力してください。';
          return result.focus();
        }
        const fields = { action: 'release', id: row.id, reason: reason.value };
        const done = await post(fields, result);
        if (!done) return fail(result, actions);
        data = done;
        finish({ id: row.id, text: '解除しました。' });
      };
      box.replaceChildren(form);
      reason.focus();
    });
    open.setAttribute('aria-label', '「' + (row.title || '名前なし') + '」を解除');
    box.append(open);
    return box;
  }

  function line(row, item) {
    const node = el('li');
    node.dataset.item = item.item;
    const heading = el('strong', item.label);
    heading.tabIndex = -1;
    const state = el('span', '', 'version-state');
    const lost = el('span', '', 'version-state attention');
    const numbers = el('small');
    const area = el('div');
    const result = status();
    node.append(heading, ' ', state, ' ', lost, numbers);
    function mark(value, kept) {
      state.textContent = states[value] ?? '';
      state.classList.toggle('attention', !['same', null].includes(value));
      lost.textContent = kept ? '' : '本文なし';
    }
    mark(item.state, item.state === 'added' || item.kept);
    if (item.state === 'added') return node;
    numbers.textContent = [
      (item.no ? '第' + item.no + '版' : '版の番号が分かりません') +
        (item.state === 'changed' && item.nowNo ? ' → 現在 第' + item.nowNo + '版' : ''),
      item.renamed !== undefined && '今の名前 ' + (item.renamed || '名前なし'),
    ]
      .filter(Boolean)
      .join(' ・ ');
    const text = item.state === 'changed' ? '差を見る' : '固定した本文を見る';
    const open = button(text, () => look());
    open.setAttribute('aria-label', item.label + 'の' + text);
    open.setAttribute('aria-expanded', 'false');
    const actions = el('div', undefined, 'actions');
    actions.append(open);
    node.append(actions, area, result);

    async function look() {
      if (busy) return;
      if (open.getAttribute('aria-expanded') === 'true') {
        area.replaceChildren();
        open.setAttribute('aria-expanded', 'false');
        return;
      }
      const path =
        '/api/baselines?' + new URLSearchParams({ projectId, id: row.id, item: item.item });
      const found = await request(path, {}, '読み込んでいます。', result);
      if (!found) return result.focus();
      open.setAttribute('aria-expanded', 'true');
      // 一覧を出した後に資料が変わっていれば、今の状態を示す。
      mark(found.state, found.body !== null);
      const fixed = found.no ? '固定した第' + found.no + '版' : '固定した本文';
      const title = el('h4');
      title.tabIndex = -1;
      area.replaceChildren(title);
      if (found.body === null) {
        title.textContent = '固定した本文は残っていません';
        area.append(el('p', erasedText(found) || '固定した時の本文を読めません。'));
        return title.focus();
      }
      if (found.changes) {
        title.textContent = fixed + 'から現在までの差';
        area.append(el('p', '「旧」は固定した内容、「新」は現在の保存内容の行です。'));
        if (found.partial)
          area.append(el('p', '変更が多いため、変わった範囲をまとめて示しています。'));
        showLines(area, found.changes);
      } else {
        title.textContent = fixed + 'の内容';
        if (found.state === 'same') area.append(el('p', '現在の内容と同じです。'));
        if (found.state === 'deleted')
          area.append(el('p', '資料は削除済みです。固定した時の本文だけが残っています。'));
      }
      const whole = el('details', undefined, 'fold');
      const content = el('pre', found.body);
      content.tabIndex = 0;
      content.setAttribute('aria-label', item.label + 'の固定した本文');
      whole.open = !found.changes;
      whole.append(el('summary', '固定した本文の全文'), content);
      area.append(whole);
      if (found.erase) {
        const ask = button('固定した本文を消す', () => question(found.erase));
        ask.setAttribute('aria-label', item.label + 'の固定した本文を消す');
        area.append(ask);
      }
      title.focus();
    }

    // 過去の版の画面に出ない本文にも、誤って書いた値を消す手段を用意する。
    function question({ baselines, uses, confirmation }) {
      const box = el('div', undefined, 'version-question');
      const title = el('h4', '固定した本文を消しますか？');
      title.tabIndex = -1;
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', title.textContent);
      const names = baselines.map((name) => '「' + (name || '名前なし') + '」').join('、');
      box.append(
        title,
        el(
          'p',
          names +
            'で固定した本文です。' +
            usedText(uses) +
            '消すと、固定した時の内容と、今との差を見られなくなります。',
          'attention',
        ),
        el('p', '固定した日時・名前・版の番号は残ります。消した本文は元に戻せません。'),
        el('p', residue),
      );
      const erase = button('本文を消す', async () => {
        if (busy) return;
        const fields = {
          action: 'erase',
          id: row.id,
          item: item.item,
          confirmation,
          approved: true,
        };
        const done = await post(fields, result);
        if (!done) return fail(result, actions);
        data = done;
        area.replaceChildren();
        open.setAttribute('aria-expanded', 'false');
        mark(item.state, false);
        result.textContent =
          '固定した本文を消しました。控え、空き領域、取り消しや照合の記録などには残ることがあります。漏れて困る値は、発行元で無効にするか変更してください。';
        show(result);
      });
      erase.className = 'danger';
      const cancel = button('やめる', () => {
        box.remove();
        for (const other of area.children) other.hidden = false;
        area.lastElementChild.focus();
      });
      for (const other of area.children) other.hidden = true;
      box.append(erase, cancel);
      area.append(box);
      title.focus();
    }
    return node;
  }

  await load();
}
