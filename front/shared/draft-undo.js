import { api } from '/static/api/client.js';

// 案件の再確認中と保存中は、画面が入力欄を隠すか操作を止める。
export function waiting(nav, area) {
  return nav.dataset.projectState === 'loading' || Boolean(area.closest('[inert], [hidden]'));
}
// 終わるまで結論を出さずに待つ。panel が外れたら待つのをやめる。
export async function settled(nav, area, panel) {
  const held = () => panel.isConnected && waiting(nav, area);
  if (!held()) return;
  await new Promise((resolve) => {
    const observer = new document.defaultView.MutationObserver(() => {
      if (held()) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributeFilter: ['hidden', 'inert', 'data-project-state'],
    });
  });
}

// 同じ文字が数百万回続いても、重なる一致を含めて線形時間で一意性を確認する。
function uniquePosition(value, pattern) {
  if (!pattern || pattern.length > value.length) return -1;
  if (pattern.length < 256) {
    const first = value.indexOf(pattern);
    return first >= 0 && value.indexOf(pattern, first + 1) < 0 ? first : -1;
  }
  const prefix = new Uint32Array(pattern.length);
  for (let i = 1, j = 0; i < pattern.length; i++) {
    while (j && pattern[i] !== pattern[j]) j = prefix[j - 1];
    if (pattern[i] === pattern[j]) j++;
    prefix[i] = j;
  }
  let first = -1;
  for (let i = 0, j = 0; i < value.length; i++) {
    while (j && value[i] !== pattern[j]) j = prefix[j - 1];
    if (value[i] === pattern[j]) j++;
    if (j === pattern.length) {
      if (first !== -1) return -1;
      first = i + 1 - j;
      j = prefix[j - 1];
    }
  }
  return first;
}

// 入力イベントごとに置換区間を求める。複数箇所をまたぐ編集は安全側で競合扱いにする。
export function followEdit(previous, current, changes) {
  if (previous === current) return true;
  // 本文全体を残したまま前後に追記した場合は、両側の追記を保つ。
  const offset = uniquePosition(current, previous);
  if (offset >= 0) {
    for (const change of changes) change.start += offset;
    return true;
  }
  let prefix = 0,
    suffix = 0;
  const min = Math.min(previous.length, current.length);
  while (prefix < min && previous[prefix] === current[prefix]) prefix++;
  while (suffix < min - prefix && previous.at(-1 - suffix) === current.at(-1 - suffix)) suffix++;
  const end = previous.length - suffix;
  const shift = current.length - previous.length;
  for (const change of changes) {
    if (change.start >= end) change.start += shift;
    else if (change.start + change.after.length > prefix) return false;
  }
  return true;
}

export function restore(value, changes) {
  let boundary = value.length;
  let result = value;
  for (const { start, before, after } of [...changes].sort((a, b) => b.start - a.start)) {
    if (start < 0 || start + after.length > boundary || uniquePosition(value, after) !== start)
      return null;
    result = result.slice(0, start) + before + result.slice(start + after.length);
    boundary = start;
  }
  return result;
}

export function mountUndo(anchor, editor, projectId, ready) {
  const panel = document.createElement('div');
  panel.className = 'draft-undo';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '直前のAI反映を元に戻す';
  const message = document.createElement('div');
  message.setAttribute('role', 'status');
  panel.append(button, message);
  anchor.after(panel);
  let target,
    record,
    previous,
    generation = 0;
  let savedRevision,
    cleared = false;
  function clear() {
    cleared = false;
    generation++;
    record = null;
    panel.hidden = button.hidden = true;
    previous = undefined;
    button.disabled = false;
    message.replaceChildren();
  }
  function conflict(reason) {
    message.replaceChildren();
    const title = document.createElement('p');
    title.textContent = reason + ' 一括取消は行いません。';
    const diff = document.createElement('pre');
    diff.textContent =
      record.changes
        .map(({ before, after }) => '反映前\n' + before + '\n反映後\n' + after)
        .join('\n\n') +
      '\n現在の下書き\n' +
      editor.value;
    message.append(title, diff);
  }
  function track() {
    if (!record || editor.value === previous) return;
    generation++;
    button.disabled = false;
    message.replaceChildren();
    record.conflict ||= !followEdit(previous, editor.value, record.changes);
    // 新しい反映を除いた本文で、保存済みの変更位置に手編集だけを追随させる。
    const prior = record.prior;
    if (prior?.record && !record.conflict) {
      const value = restore(editor.value, record.changes);
      if (value === null) record.conflict = true;
      else {
        prior.record.conflict ||= !followEdit(prior.value, value, prior.record.changes);
        prior.value = value;
      }
    }
    previous = editor.value;
  }
  function show(changes, conflicted, selectionRevision, revision, initial) {
    record = { changes, conflict: conflicted, selectionRevision, revision, projectId: projectId() };
    record.conflict ||= restore(initial, changes) === null;
    previous = initial;
    panel.hidden = button.hidden = false;
    track();
  }
  async function read() {
    if (!target) return api('/api/draft-check');
    return api(
      '/api/design?' + new URLSearchParams({ projectId: projectId(), id: target.id, undo: '1' }),
    );
  }
  async function open(doc) {
    clear();
    target = doc;
    savedRevision = undefined;
    if (!doc || !['SPEC', 'DESIGN'].includes(doc.type)) return;
    const id = generation;
    try {
      const saved = await read();
      if (id !== generation || !panel.isConnected) return;
      if (!ready() || JSON.stringify(saved.document) !== JSON.stringify(doc))
        throw new Error('資料の版を再確認してください。');
      savedRevision = saved.record?.revision ?? null;
      if (!saved.record) return;
      const { changes, conflict, revision } = saved.record;
      show(
        changes,
        conflict,
        saved.selectionRevision,
        revision,
        doc.content.replace(/\r\n?/g, '\n'),
      );
    } catch {
      if (generation !== id || !panel.isConnected) return;
      panel.hidden = false;
      message.textContent = '反映記録を取得できません。改題は保存できます。';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = '反映記録を再取得';
      retry.onclick = () => open(doc);
      message.append(retry);
    }
  }
  button.onclick = async () => {
    if (!record || button.disabled || !ready() || record.projectId !== projectId()) return;
    track();
    const id = ++generation;
    const own = record;
    const nav = document.getElementById('app-nav');
    button.disabled = true;
    try {
      // 案件の再確認が重なったら、終わるのを待って最新の版と照合し直す。
      let saved;
      do {
        await settled(nav, editor, panel);
        if (id === generation && panel.isConnected) saved = await read();
      } while (id === generation && panel.isConnected && waiting(nav, editor));
      if (id !== generation && record === own && !button.disabled)
        message.textContent =
          '確認中に下書きが変わったため、元に戻していません。もう一度「直前のAI反映を元に戻す」を押してください。';
      if (id !== generation || !panel.isConnected || !ready()) return;
      const same = target
        ? JSON.stringify(saved.document) === JSON.stringify(target) &&
          (saved.record?.revision ?? null) === savedRevision &&
          saved.selectionRevision === record.selectionRevision
        : saved.projectId === record.projectId &&
          saved.version.split('/')[0] === String(record.selectionRevision);
      if (!same) return conflict('案件・資料または版が変わりました。');
      track();
      const value = record.conflict ? null : restore(editor.value, record.changes);
      if (value === null) return conflict('反映箇所が変更されたか、位置が曖昧です。');
      const { prior, revision } = record;
      clear();
      cleared = Boolean(revision || prior?.cleared);
      if (prior?.record) {
        record = prior.record;
        previous = value;
        button.hidden = false;
      }
      editor.value = value;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.focus();
      panel.hidden = false;
      message.textContent = '直前のAI反映を下書きで元に戻しました。未保存です。';
    } catch {
      if (id === generation) conflict('資料の版を確認できません。');
    } finally {
      if (id === generation) button.disabled = false;
    }
  };
  clear();
  editor.addEventListener('input', track);
  const form = editor.closest('form');
  form.addEventListener('reset', clear);
  return {
    open,
    clear,
    remember(original, selected, version, content) {
      if (target && savedRevision === undefined)
        throw new Error(
          '反映記録の取得完了を待ってください。取得に失敗した場合は下の再取得ボタンを押してください。',
        );
      track();
      // 保持するのは保存済み記録と未保存の直前1回のみ。
      const prior = record?.revision ? { record, value: original } : (record?.prior ?? { cleared });
      if (prior.record) {
        prior.record.conflict ||= !followEdit(prior.value, original, prior.record.changes);
        prior.value = original;
      }
      clear();
      const changes = selected
        .map(({ before, after }) => ({ before, after, start: original.indexOf(before) }))
        .sort((a, b) => a.start - b.start);
      let offset = 0;
      for (const item of changes) {
        item.start += offset;
        offset += item.after.length - item.before.length;
      }
      editor.value = content;
      show(changes, false, Number(version.split('/')[0]), undefined, editor.value);
      record.prior = prior;
    },
    fields() {
      track();
      if (cleared) return { undoCleared: true, undoRevision: savedRevision };
      if (!record) return {};
      // 反映後の文字列は通常の本文から復元できる。競合時だけ比較用の原文を送る。
      const draftUndo = record.changes.map(({ start, before, after }) =>
        editor.value.startsWith(after, start)
          ? { start, before, length: after.length }
          : { start, before, after },
      );
      return { draftUndo, undoConflict: record.conflict, undoRevision: savedRevision };
    },
    dispose() {
      clear();
      editor.removeEventListener('input', track);
      form.removeEventListener('reset', clear);
      panel.remove();
    },
  };
}
