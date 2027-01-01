// タスクの状態名・記号・タブの分け方を全画面で共有する。色は styles/nav.css の --task-* にまとめる。
export const taskStatuses = {
  pending: '未着手',
  in_progress: '作業中',
  awaiting_approval: '承認待ち',
  done: '完了',
};
export const taskStates = { ...taskStatuses, paused: '中断中', unknown: '未確認' };
export const taskTabs = { active: '未着手・作業中・承認待ち', done: '完了' };

// 中断記録は作業中のタスクにだけ付く。保存値と分けて表示する。
export const stateOf = (task) => (task.checkpoint ? 'paused' : (task.status ?? 'unknown'));
// 完了以外は中断中・未確認も含めて作業中側に置き、どのタブにも出ないタスクを作らない。
export const tabOf = (state) => (state === 'done' ? 'done' : 'active');

export function nextTab(key, current) {
  const keys = Object.keys(taskTabs);
  const index = keys.indexOf(current);
  if (key === 'Home') return keys[0];
  if (key === 'End') return keys.at(-1);
  if (key === 'ArrowRight') return keys[(index + 1) % keys.length];
  if (key === 'ArrowLeft') return keys[(index - 1 + keys.length) % keys.length];
}

const icons = {
  pending: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18',
  in_progress: 'M6 4l13 8-13 8z',
  awaiting_approval: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2',
  done: 'M4 12l5 5L20 6',
  paused: 'M7 4h3v16H7zM14 4h3v16h-3z',
};
export function statusBadge(state, text = taskStates[state] ?? taskStates.unknown) {
  const badge = document.createElement('span');
  badge.className = 'task-badge ' + state;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', icons[state] ?? icons.pending);
  svg.append(path);
  badge.append(svg, text);
  return badge;
}

// 完了率。切り捨てるため、100% は全件が完了したときだけになる。1件でも完了していれば 1% 以上にする。
// 保存側の app/services/tasks/plan.mjs と同じ決め方にする。
export const completionRate = (done, total) =>
  done ? Math.max(1, Math.floor((100 * done) / total)) : 0;

// タブの直下では名前と件数を繰り返さない。読み上げでは、どのタブの一覧かを補う。
export function tabListTitle(label) {
  const title = document.createDocumentFragment();
  const hidden = document.createElement('span');
  hidden.className = 'assist';
  hidden.textContent = label + 'の';
  title.append(hidden, '一覧');
  return title;
}

// 一覧は1つのパネルを使い、表示する側だけを切り替える。選択や入力には触れない。
export function taskTabBar(bar, panel, onSelect, labels = taskTabs) {
  const buttons = new Map();
  bar.classList.add('task-tabs');
  bar.setAttribute('role', 'tablist');
  panel.setAttribute('role', 'tabpanel');
  for (const [key, label] of Object.entries(labels)) {
    const button = document.createElement('button');
    const count = document.createElement('span');
    button.type = 'button';
    button.id = panel.id + '-tab-' + key;
    button.dataset.tab = key;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', panel.id);
    button.append(label + ' ', count);
    button.onclick = () => onSelect(key);
    button.onkeydown = (event) => {
      const next = nextTab(event.key, key);
      if (!next) return;
      event.preventDefault();
      onSelect(next);
      buttons.get(next).focus();
    };
    buttons.set(key, button);
    bar.append(button);
  }
  return {
    buttons,
    update(current, counts) {
      for (const [key, button] of buttons) {
        button.setAttribute('aria-selected', String(key === current));
        button.tabIndex = key === current ? 0 : -1;
        button.lastChild.textContent = counts[key] + '件';
      }
      panel.setAttribute('aria-labelledby', buttons.get(current).id);
    },
  };
}
