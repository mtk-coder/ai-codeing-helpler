import { createFold } from '/static/shared/fold.js';
import { el } from '/static/utils/dom.js';

const choices = [
  ['', '未入力'],
  ['needed', '必要'],
  ['unneeded', '不要'],
  ['undecided', '未定'],
];
const attention = ['目標値が空', '理由が空', '未定'];

// 非機能要件の入力欄。verify は、画面を開いたときの案件が今も作業対象かを照合する。
export async function mountNonfunctional(root, projectId, api, verify) {
  const title = el('h2', '非機能要件（機能以外の条件）');
  title.id = 'nonfunctional-title';
  const lead = el(
    'p',
    '速さ、止まりにくさ、安全など、機能以外の条件を6つの分類で決めます。分かるところからで構いません。未入力や未定が残っていても、ほかの作業は進められます。',
  );
  const status = el('p', '読み込み中…');
  status.setAttribute('role', 'status');
  const problem = el('p', undefined, 'nonfunctional-error');
  problem.setAttribute('role', 'alert');
  root.replaceChildren(title, lead, status, problem);

  let data;
  try {
    data = await api('/api/nonfunctional?' + new URLSearchParams({ projectId }), {
      cache: 'no-store',
    });
  } catch (error) {
    status.textContent = '';
    problem.textContent = '非機能要件を読み込めませんでした。' + error.message;
    return;
  }
  status.textContent = '';

  const form = el('form');
  form.autocomplete = 'off';
  form.setAttribute('aria-labelledby', title.id);
  const fold = createFold('design-nonfunctional', '分類ごとの条件');
  const fields = el('div', undefined, 'nonfunctional-items');
  fold.element.append(fields);
  const values = ({ decision, target, reason }) =>
    JSON.stringify([decision.value, target.value, reason.value]);

  function area(row, name, label, example) {
    const box = el('div');
    const input = el('textarea');
    input.id = 'nonfunctional-' + row.key + '-' + name;
    input.rows = 3;
    input.maxLength = data.textLimit;
    input.defaultValue = row[name];
    const caption = el('label', label);
    caption.htmlFor = input.id;
    // 例を入力欄に入れると、決めた値と見分けられない。欄の外に文として示す。
    const hint = el('p', example, 'nonfunctional-example');
    hint.id = input.id + '-example';
    input.setAttribute('aria-describedby', hint.id);
    box.append(caption, input);
    return { box, input, hint };
  }

  const rows = data.items.map((row) => {
    const group = el('fieldset');
    const badge = el('span', undefined, 'nonfunctional-state');
    const legend = el('legend', row.name + '　');
    legend.append(badge);
    const note = el('p', row.description);
    note.id = 'nonfunctional-' + row.key + '-note';
    const decision = el('select');
    decision.id = 'nonfunctional-' + row.key;
    decision.setAttribute('aria-describedby', note.id);
    for (const [value, label] of choices) {
      const option = el('option', label);
      option.value = value;
      decision.append(option);
    }
    decision.value = row.decision;
    const caption = el('label', 'この条件は必要ですか');
    caption.htmlFor = decision.id;
    const target = area(row, 'target', '目標値', '目標値の記入例　' + row.targetExample);
    const reason = area(row, 'reason', '不要の理由', '理由の記入例　' + row.reasonExample);
    group.append(legend, note, caption, decision, target.box, target.hint, reason.box, reason.hint);
    const entry = {
      key: row.key,
      name: row.name,
      decision,
      target: target.input,
      reason: reason.input,
      saved: '',
      state: row.state,
    };
    entry.saved = values(entry);
    entry.show = () => {
      // 判断を変えても書いた文は消さず、戻したときに再び示す。
      const unneeded = decision.value === 'unneeded';
      target.box.hidden = decision.value !== 'needed';
      reason.box.hidden = reason.hint.hidden = !unneeded;
      // 決める前から、どんな値を書くのかが分かるようにする。
      target.hint.hidden = unneeded;
      badge.textContent = values(entry) === entry.saved ? entry.state : '未保存';
      badge.classList.toggle('attention', attention.includes(badge.textContent));
    };
    group.oninput = () => {
      status.textContent = problem.textContent = '';
      entry.show();
      summarize();
    };
    entry.show();
    fields.append(group);
    return entry;
  });

  function summarize() {
    const count = (state) => rows.filter((row) => row.state === state).length;
    fold.count.textContent = '入力済み ' + count('入力済み') + ' / ' + rows.length + '件';
    const unsaved = rows.filter((row) => values(row) !== row.saved).length;
    const rest = [...attention, '未入力']
      .filter(count)
      .map((state) => state + ' ' + count(state) + '件');
    // 閉じていても、保存していない入力に気付けるようにする。
    fold.note.textContent = [
      ...(unsaved ? ['未保存 ' + unsaved + '件'] : []),
      ...(count('未入力') === rows.length ? ['まだ入力していません'] : rest),
    ].join('、');
  }
  summarize();

  const save = el('button', '非機能要件を保存', 'primary');
  const actions = el('div', undefined, 'actions');
  actions.append(save);
  // 結果は、押したボタンのすぐ下に出す。
  form.append(fold.element, actions, status, problem);
  root.append(form);

  let busy = false;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    // ボタンを無効にするとキーボードの位置を失うため、入力欄だけを止める。
    fields.inert = true;
    problem.textContent = '';
    status.textContent = '保存中…';
    const sent = rows.map(values);
    try {
      if (!(await verify())) {
        status.textContent = '';
        problem.textContent = '作業対象を確認できないため、保存していません。もう一度押してください。';
        return;
      }
      const items = Object.fromEntries(
        rows.map(({ key, decision, target, reason }) => [
          key,
          { decision: decision.value, target: target.value, reason: reason.value },
        ]),
      );
      const result = await api('/api/nonfunctional', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, revision: data.revision, items }),
      });
      data.revision = result.revision;
      rows.forEach((row, i) => {
        row.saved = sent[i];
        row.state = result.items.find((item) => item.key === row.key).state;
        row.show();
      });
      summarize();
      const rest = rows.filter((row) => row.state !== '入力済み').map((row) => row.name);
      status.textContent = rest.length
        ? '保存しました。まだ決まっていない分類　' + rest.join('、')
        : '保存しました。6分類すべてを入力済みです。';
      form.dispatchEvent(new document.defaultView.Event('ach:saved', { bubbles: true }));
    } catch (error) {
      status.textContent = '';
      problem.textContent = [400, 409, 413].includes(error.status)
        ? '保存していません。' + error.message
        : '保存結果を確認できません。入力を控えて再読み込みし、保存済みの内容を確認してください。';
    } finally {
      busy = false;
      fields.inert = false;
    }
  };
}
