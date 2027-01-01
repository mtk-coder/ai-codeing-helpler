// 一覧の展開・折りたたみを全画面でそろえる。見出しと件数は閉じても残し、中の選択や入力には触れない。
// 開閉の状態は固定の一覧名とともにブラウザーのタブ内だけに残す。案件の ID や内容は保存しない。
const storageKey = 'ach-folds';
let memory = {};

function read() {
  try {
    const saved = JSON.parse(document.defaultView.sessionStorage.getItem(storageKey));
    if (saved && typeof saved === 'object') return { ...memory, ...saved };
  } catch {
    /* 保存領域を使えない場合も、表示中の画面では状態を保つ */
  }
  return memory;
}
export function savedFold(name, initial = true) {
  const value = read()[name];
  return typeof value === 'boolean' ? value : initial;
}
export function saveFold(name, open) {
  memory = { ...read(), [name]: open };
  try {
    document.defaultView.sessionStorage.setItem(storageKey, JSON.stringify(memory));
  } catch {
    /* 上と同じ */
  }
}

// 利用者が見出しを押したときだけ記録する。検索やリンクで一時的に開いた状態は残さない。
// 1つの欄を複数の一覧で使い回す場合は、name に現在の一覧名を返す関数を渡す。
export function bindFold(details, name, initial = true) {
  const key = () => (typeof name === 'function' ? name() : name);
  details.classList.add('fold');
  details.open = savedFold(key(), initial);
  details
    .querySelector(':scope > summary')
    .addEventListener('click', () => saveFold(key(), !details.open));
}

// 結果やエラーは、応答を待つ間に閉じられても開いて示す。利用者が選んだ開閉の記録は変えない。
export function reveal(element) {
  for (let fold = element.closest('details'); fold; fold = fold.parentElement?.closest('details'))
    fold.open = true;
}

// 履歴の1件のような、一覧の中の項目に使う。描画し直しても利用者が選んだ開閉を保つ。
// 項目の ID を含むため、保存領域には書かない。
export function entryFolds() {
  const states = new Map();
  return (details, id, initial = false) => {
    details.classList.add('fold');
    details.open = states.get(id) ?? initial;
    details
      .querySelector(':scope > summary')
      .addEventListener('click', () => states.set(id, !details.open));
    return details;
  };
}

export function createFold(name, title, { heading = 'h3', initial = true } = {}) {
  const element = document.createElement('details');
  const summary = document.createElement('summary');
  const label = document.createElement(heading);
  const count = document.createElement('span');
  const note = document.createElement('span');
  label.className = 'fold-title';
  label.append(title);
  count.className = 'fold-count';
  note.className = 'fold-note';
  summary.append(label, count, note);
  element.append(summary);
  bindFold(element, name, initial);
  return { element, label, count, note };
}
