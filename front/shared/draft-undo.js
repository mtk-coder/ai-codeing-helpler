import { api } from '/static/api/client.js';

// 入力イベントごとに置換区間を求める。複数箇所をまたぐ編集は安全側で競合扱いにする。
export function followEdit(previous, current, changes) {
  if (previous === current) return true;
  // 本文全体を残したまま前後に追記した場合は、両側の追記を保つ。
  const offset = current.indexOf(previous);
  if (offset >= 0 && offset === current.lastIndexOf(previous)) {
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
    if (
      start < 0 ||
      start + after.length > boundary ||
      value.indexOf(after) !== start ||
      value.lastIndexOf(after) !== start
    )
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
  function clear() {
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
    if (!doc || !['SPEC', 'DESIGN'].includes(doc.type)) return;
    const id = generation;
    try {
      const saved = await read();
      if (
        id !== generation ||
        !panel.isConnected ||
        !saved.record ||
        JSON.stringify(saved.document) !== JSON.stringify(doc)
      )
        return;
      const { changes, conflict, revision } = saved.record;
      show(
        changes,
        conflict,
        saved.selectionRevision,
        revision,
        doc.content.replace(/\r\n?/g, '\n'),
      );
    } catch {
      /* 読み取り失敗時も通常の編集と保存は維持する。 */
    }
  }
  button.onclick = async () => {
    if (!record || button.disabled || !ready() || record.projectId !== projectId()) return;
    track();
    const id = ++generation;
    button.disabled = true;
    try {
      const saved = await read();
      if (id !== generation || !panel.isConnected || !ready() || editor.closest('[hidden],[inert]'))
        return;
      const same = target
        ? JSON.stringify(saved.document) === JSON.stringify(target) &&
          (record.revision === undefined || saved.record?.revision === record.revision) &&
          saved.selectionRevision === record.selectionRevision
        : saved.projectId === record.projectId &&
          saved.version.split('/')[0] === String(record.selectionRevision);
      if (!same) return conflict('案件・資料または版が変わりました。');
      track();
      const value = record.conflict ? null : restore(editor.value, record.changes);
      if (value === null) return conflict('反映箇所が変更されたか、位置が曖昧です。');
      clear();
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
    remember(original, selected, version) {
      clear();
      const changes = selected
        .map(({ before, after }) => ({ before, after, start: original.indexOf(before) }))
        .sort((a, b) => a.start - b.start);
      let offset = 0;
      for (const item of changes) {
        item.start += offset;
        offset += item.after.length - item.before.length;
      }
      show(changes, false, Number(version.split('/')[0]), undefined, editor.value);
    },
    fields() {
      track();
      return record ? { draftUndo: record.changes, undoConflict: record.conflict } : {};
    },
    dispose() {
      clear();
      editor.removeEventListener('input', track);
      form.removeEventListener('reset', clear);
      panel.remove();
    },
  };
}
