import { createFold, reveal } from '../../shared/fold.js';
import { signedText } from '../../shared/signoff.js';
import { el } from '../../utils/dom.js';

const states = { kept: '', erased: '本文なし', broken: '読めません' };
const reasons = {
  limit: '版の数か合計の大きさが上限を超えたため、本文を自動で消しました。',
  user: '利用者が本文を消しました。',
  broken: '本文を読めなくなったため、利用者が消しました。',
};
export const residue =
  '消した後も、データベースのファイルの空き領域、以前の控え、今の資料、ほかの版、この本文から作ったタスク、確定・対象外・取り下げにした要件、反映の取り消し、矛盾の修正、AI との照合の記録などに、同じ値が残ることがあります。下書きの反映を取り消したり、矛盾の修正を元に戻したりすると、消した値が本文に戻ることもあります。漏れて困る値は、発行元で無効にするか変更してください。';
// 長い一覧と差は、少しずつ表示する。残りの件数を示し、省いたことが分かるようにする。
const steps = { rows: 20, lines: 300 };

export function button(text, click, className) {
  const node = el('button', text, className);
  node.type = 'button';
  node.onclick = click;
  return node;
}
export function paged(items, step, show, unit) {
  let shown = 0;
  const more = button('');
  function next() {
    const nodes = items.slice(shown, shown + step).map(show);
    shown += nodes.length;
    more.textContent = '続きを表示（残り ' + (items.length - shown) + unit + '）';
    more.hidden = shown >= items.length;
    return nodes;
  }
  return { more, next };
}

// 差の行を新旧の色で示す。box には続きを表示するボタンも加える。
export function showLines(box, changes) {
  const lines = el('div', undefined, 'revision-lines');
  lines.tabIndex = 0;
  lines.setAttribute('role', 'group');
  lines.setAttribute('aria-label', '変わった行');
  const { more, next } = paged(
    changes,
    steps.lines,
    (change) => {
      const line = el('div', change.side + ' ' + change.line + '行　' + change.text);
      line.dataset.side = change.side;
      return line;
    },
    '行',
  );
  const add = () => lines.append(...next());
  more.onclick = () => {
    add();
    lines.focus();
  };
  add();
  box.append(lines, more);
}

// 本文を消した日時と理由。記録がなければ空にする。
export const erasedText = ({ erased, reason }) =>
  [erased && new Date(erased).toLocaleString('ja-JP'), reasons[reason]]
    .filter(Boolean)
    .join(' ・ ');

export const versionTitle = (row) =>
  '第' + row.no + '版 ・ ' + signedText(row.saved ? { at: row.saved, name: row.name } : {});

export function usedText(uses) {
  const names = (sure) =>
    uses
      .filter((use) => use.sure === sure)
      .map((use) => use.name)
      .join('・');
  return [
    names(true) && names(true) + 'に使った版です。',
    names(false) &&
      names(false) + 'に使った可能性がある版です（使った版を記録から確かめられません）。',
  ]
    .filter(Boolean)
    .join('');
}

// 保存した資料の過去の版を示す。差を見る、本文を消すの結果は、操作した版の中に示す。
// eager が false なら、開いたときに初めて読む。onRows は一覧を読むたび、onErased は消した後に呼ぶ。
export function mountVersions(
  root,
  item,
  { projectId, api, current, eager = true, onRows = () => {}, onErased = () => {} },
) {
  root.replaceChildren();
  if (!item?.id) return;
  const fold = createFold('design-versions', '過去の版', { heading: 'span', initial: false });
  const panel = fold.element;
  const status = el('p');
  status.setAttribute('role', 'status');
  status.tabIndex = -1;
  const body = el('div');
  panel.append(status, body);
  panel.classList.add('versions');
  root.append(panel);
  const mounted = () => panel.parentNode === root;
  const params = (extra) => '/api/design?' + new URLSearchParams(extra);
  let busy = false,
    loaded = false;

  async function request(path, options, text, place) {
    busy = true;
    body.inert = true;
    place.textContent = text;
    try {
      const data = await api(path, options);
      if (mounted() && current()) return data;
      // 別のウィンドウから戻ったときなど、案件を確かめている間の応答は使わない。
      place.textContent =
        '作業案件を確認したため、結果を表示していません。読み込み直してください。';
    } catch (error) {
      place.textContent = error.message;
    } finally {
      busy = false;
      body.inert = false;
    }
  }

  async function load() {
    const path = params({ projectId, id: item.id, versions: 1 });
    const data = await request(path, { cache: 'no-store' }, '過去の版を読み込んでいます。', status);
    if (!data) {
      fold.note.textContent = '読み込めませんでした';
      body.replaceChildren(button('読み込み直す', reload));
      return;
    }
    loaded = true;
    status.textContent = '';
    render(data);
  }

  // 押したボタンは読み直すと消えるため、結果のある場所へ焦点を移す。
  async function reload() {
    await load();
    (status.textContent ? status : panel.querySelector('summary')).focus();
  }

  function render({ rows, odd, recorded }, notice) {
    const broken = rows.filter((row) => row.state === 'broken').length + odd;
    fold.count.textContent = rows.length + '版';
    fold.note.textContent = [
      broken && '壊れた版 ' + broken + '件',
      !recorded && '今の本文が版に残っていません',
    ]
      .filter(Boolean)
      .join('・');
    fold.note.classList.toggle('attention', !!fold.note.textContent);
    const list = el('ul');
    const newest = rows.toReversed();
    const { more, next } = paged(newest, steps.rows, (row) => entry(row, rows, notice), '版');
    const add = () => {
      const nodes = next();
      list.append(...nodes);
      return nodes;
    };
    more.onclick = () => add()[0].querySelector('button, strong').focus();
    add();
    // 操作した版が続きの中にあっても、結果を見えるところに示す。
    while (notice && !list.querySelector('[data-notice]') && !more.hidden) add();
    body.replaceChildren();
    if (!recorded)
      body.append(
        el(
          'p',
          '今の本文を、まだ過去の版に残せていません。空き容量が足りなかった可能性があります。今の資料はそのまま使えます。空きを増やしてから、アプリを起動し直すか、この資料の本文を直して保存すると残ります。',
          'attention',
        ),
      );
    if (broken)
      body.append(
        el(
          'p',
          '壊れた版があると、案件の控えを作れません。今の資料には影響しません。「読めません」と示した版を直すか消してください。',
          'attention',
        ),
      );
    if (odd) {
      const link = el('a', '設定の「データ保存先と控え」を開く');
      link.href = '/settings?view=storage' + document.defaultView.location.hash;
      const note = el(
        'p',
        '番号を読めない版が' + odd + '件あります。この一覧には出ません。',
        'attention',
      );
      note.append(link);
      body.append(note);
    }
    body.append(
      el(
        'p',
        '本文を変えて保存するたびに残ります。最新の版の本文は消せません。消したい値があるときは、先に資料の本文を直して保存してください。',
      ),
      list,
      more,
    );
    onRows(rows);
  }

  function entry(row, rows, notice) {
    const latest = row === rows.at(-1);
    const node = el('li');
    const name = '第' + row.no + '版';
    const heading = el('strong', name);
    heading.tabIndex = -1;
    node.append(heading);
    for (const badge of [latest && '最新', states[row.state]].filter(Boolean)) {
      const mark = el('span', badge, 'version-state');
      if (badge === states.broken) mark.classList.add('attention');
      node.append(' ', mark);
    }
    const signed = signedText(row.saved ? { at: row.saved, name: row.name } : {});
    const renamed = row.title !== item.title && 'この時の名前 ' + row.title;
    node.append(el('small', [signed, renamed].filter(Boolean).join(' ・ ')));
    const used = usedText(row.uses);
    if (used) node.append(el('p', used));
    if (row.state === 'erased') {
      node.append(el('p', erasedText(row) || '本文は残っていません。'));
    }
    const actions = el('div', undefined, 'actions');
    const area = el('div');
    const result = el('p');
    result.setAttribute('role', 'status');
    result.tabIndex = -1;
    if (notice?.no === row.no) {
      result.dataset.notice = '';
      result.textContent = notice.text;
    }
    function action(text, run) {
      const control = button(text, run);
      control.setAttribute('aria-label', name + 'の' + text);
      actions.append(control);
      return control;
    }
    const parts = { row, rows, name, area, result };
    if (row.state === 'kept') {
      const view = action(latest ? '本文を見る' : '現在との差を見る', () => compare(parts, view));
      view.setAttribute('aria-expanded', 'false');
    }
    if (latest && row.state === 'broken') action('本文を今の資料で直す', () => erase(parts));
    else if (!latest && row.state !== 'erased') {
      const open = action('本文を消す', () => ask(parts, open));
    }
    node.append(actions, area, result);
    return node;
  }

  async function compare({ row, name, area, result }, control) {
    if (busy) return;
    if (control.getAttribute('aria-expanded') === 'true') {
      area.replaceChildren();
      control.setAttribute('aria-expanded', 'false');
      return;
    }
    const path = params({ projectId, id: item.id, version: row.no });
    const data = await request(path, { cache: 'no-store' }, '読み込んでいます。', result);
    if (!data) return result.focus();
    result.textContent = '';
    control.setAttribute('aria-expanded', 'true');
    const title = el('h3', name + 'から現在までの差');
    title.tabIndex = -1;
    area.replaceChildren();
    if (data.body === null) area.append(el('p', 'この版の本文は消されています。'));
    else {
      if (data.same) area.append(el('p', '現在の本文と同じ内容です。'));
      else {
        area.append(title, el('p', '「旧」は' + name + '、「新」は現在の保存内容の行です。'));
        if (data.partial)
          area.append(el('p', '変更が多いため、変わった範囲をまとめて示しています。'));
        showLines(area, data.changes);
      }
      const whole = document.createElement('details');
      const text = el('pre', data.body);
      text.tabIndex = 0;
      text.setAttribute('aria-label', name + 'の本文');
      whole.className = 'fold';
      whole.open = data.same;
      whole.append(el('summary', name + 'の本文'), text);
      area.append(whole);
    }
    // 処理中は操作を止めて焦点が外れるため、見出しがなければ押したボタンへ戻す。
    (title.isConnected ? title : control).focus();
  }

  // 消す前に、消えるもの、使い道、残り得るものを、その版の中で示して確かめる。
  function ask(parts, open) {
    const { row, rows, name, area, result } = parts;
    if (busy) return;
    result.textContent = '';
    for (const control of body.querySelectorAll('[aria-expanded=true]'))
      if (control.closest('li') === area.parentNode) control.setAttribute('aria-expanded', 'false');
    const title = el('h3', name + 'の本文を消しますか？');
    title.tabIndex = -1;
    const used = usedText(row.uses);
    const same = rows.filter((r) => r !== row && r.state === 'kept' && r.digest === row.digest);
    const box = el('div', undefined, 'version-question');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', title.textContent);
    box.append(
      title,
      ...(used
        ? [el('p', used + '消すと、その時の内容と、今との差を見られなくなります。', 'attention')]
        : []),
      ...(row.previous && !same.length
        ? [
            el(
              'p',
              '「仕様変更の影響」と、相談の「仕様変更」で、直前の版と比べられなくなります。',
              'attention',
            ),
          ]
        : []),
      ...(same.length
        ? [
            el(
              'p',
              '同じ内容の' +
                same.map((r) => '第' + r.no + '版').join('、') +
                'には、本文が残ります。',
            ),
          ]
        : []),
      el('p', '番号・日時・名前は残ります。消した本文は元に戻せません。'),
      el('p', residue),
      button('本文を消す', () => erase(parts), 'danger'),
      button('やめる', () => {
        area.replaceChildren();
        open.focus();
      }),
    );
    area.replaceChildren(box);
    title.focus();
  }

  async function erase({ row, name, area, result }) {
    if (busy) return;
    const path = params({ expectedProjectId: projectId });
    const { no, digest, uses } = row;
    const data = await request(
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId,
          action: 'eraseVersion',
          id: item.id,
          no,
          digest,
          uses,
          approved: true,
        }),
      },
      '処理しています。',
      result,
    );
    if (!data) {
      // 古い一覧のまま同じ操作を繰り返させない。
      if (!mounted()) return;
      area.replaceChildren(button('一覧を読み込み直す', reload));
      return result.focus();
    }
    const text =
      data.result === 'restored'
        ? name + 'の本文を、今の資料の本文で直しました。'
        : name +
          'の本文を消しました。控え、空き領域、取り消しや照合の記録などには残ることがあります。漏れて困る値は、発行元で無効にするか変更してください。';
    render(data, { no, text });
    onErased(data);
    const done = body.querySelector('[data-notice]');
    reveal(done);
    done.focus();
  }

  if (eager) return load();
  // 開いた状態を引き継ぐと、見ていない図の分まで一度に読む。
  panel.open = false;
  panel.addEventListener('toggle', () => panel.open && !loaded && !busy && load());
}
