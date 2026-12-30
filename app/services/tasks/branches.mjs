function validName(name) {
  return (
    typeof name === 'string' &&
    name.isWellFormed() &&
    Buffer.byteLength(name) <= 255 &&
    !['@', 'HEAD'].includes(name) &&
    !name.startsWith('-') &&
    !name.endsWith('.') &&
    !name.includes('..') &&
    !name.includes('@{') &&
    !/[\s~^:?*[\\]|\p{Cc}/u.test(name) &&
    name.split('/').every((part) => part && !part.startsWith('.') && !part.endsWith('.lock'))
  );
}

function array(value) {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === 'string') ||
    new Set(value).size !== value.length
  )
    throw new Error('計画の配列を確認してください。');
  return value;
}

// 既存の依存は毎回タスクから読む。仮計画に保存するのは追加の制約だけ。
export function schedule(tasks, drafts, names, automatic = false) {
  const saved = new Map(drafts.map((row) => [row.taskId, row]));
  if (saved.size !== drafts.length) throw new Error('タスクが重複しています。');
  const rows = new Map(),
    successors = new Map(),
    counts = new Map(),
    queue = [],
    errors = [];
  const refs = new Set(),
    prefixes = new Set();
  function reserve(name, title) {
    const key = name.normalize('NFC').toLowerCase();
    const parts = key.split('/');
    const parents = [];
    while (parts.length > 1) {
      parts.pop();
      parents.push(parts.join('/'));
    }
    if (title && (refs.has(key) || prefixes.has(key) || parents.some((p) => refs.has(p))))
      errors.push(title + '：実在または予定のブランチ名と衝突します。');
    refs.add(key);
    for (const parent of parents) prefixes.add(parent);
  }
  if (
    !Array.isArray(names) ||
    names.length > 30 ||
    names.some((name) => typeof name !== 'string' || name.length > 1024)
  )
    throw new Error('実ブランチの一覧を確認してください。');
  for (const name of names) reserve(name);
  for (const task of tasks) {
    const { id, title } = task;
    const row = saved.get(id) ?? {
      taskId: id,
      branchName:
        'task/' +
        id
          .replace(/^TASK-/, '')
          .slice(0, 12)
          .toLowerCase(),
      order: 1,
      assignee: '未割当',
      manual: [],
      extra: [],
      conflictTaskIds: [],
      reason: '',
      unknowns: [],
      confirmed: false,
    };
    const {
      branchName,
      order,
      assignee,
      manual,
      extra,
      conflictTaskIds,
      reason,
      unknowns,
      confirmed,
    } = row;
    if (
      !Number.isSafeInteger(order) ||
      order < 1 ||
      order > 999999 ||
      !['未割当', '人', 'AI Bot'].includes(assignee) ||
      typeof confirmed !== 'boolean' ||
      typeof reason !== 'string' ||
      !array(manual).every((k) => ['branchName', 'order'].includes(k))
    )
      throw new Error(title + '：順序・担当・入力内容を確認してください。');
    if (!validName(branchName)) errors.push(title + '：無効なブランチ名です。');
    else reserve(branchName, title);
    const dependsOn = [...new Set([...(task.dependsOn ?? []), ...array(extra)])];
    const unclear =
      !Array.isArray(task.dependsOn) ||
      (automatic && task.stepId && !task.dependsOn.length) ||
      /要確認|不明|未定|未確定|TBD|[?？]/i.test(title + ' ' + (task.description ?? ''));
    const pending =
      !confirmed && Boolean(unclear || array(unknowns).length || array(conflictTaskIds).length);
    rows.set(id, {
      taskId: id,
      branchName,
      order,
      assignee,
      manual,
      extra,
      conflictTaskIds,
      reason,
      unknowns: array(unknowns),
      confirmed,
      dependsOn,
      pending,
      minimum: 1,
    });
    successors.set(id, []);
    counts.set(id, dependsOn.length);
    if (!dependsOn.length) queue.push(id);
  }
  for (const [id, row] of rows) {
    for (const dep of row.dependsOn) {
      if (!rows.has(dep)) throw new Error('存在しない依存先です。' + dep);
      successors.get(dep).push(id);
    }
    for (const other of array(row.conflictTaskIds)) {
      if (other === id || !rows.has(other)) throw new Error('競合候補を確認してください。');
      if (!row.confirmed) rows.get(other).pending = true;
    }
  }
  for (const id of queue) {
    const row = rows.get(id);
    if (!row.manual.includes('order')) row.order = Math.max(row.minimum, row.order);
    if (row.order < row.minimum)
      errors.push(
        row.branchName + '：先行タスクの後（' + row.minimum + '以降）を指定してください。',
      );
    for (const next of successors.get(id)) {
      const child = rows.get(next);
      child.pending ||= row.pending;
      child.minimum = Math.max(child.minimum, row.order + 1);
      counts.set(next, counts.get(next) - 1);
      if (counts.get(next) === 0) queue.push(next);
    }
  }
  if (queue.length !== rows.size) throw new Error('依存関係が循環しています。');
  return { rows: [...rows.values()], errors };
}
