import { isDeepStrictEqual } from 'node:util';

const statuses = ['pending', 'in_progress', 'awaiting_approval', 'done'];

function required(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('空の文字列は指定できません');
  return value.trim();
}

function list(values) {
  if (!Array.isArray(values)) throw new Error('文字列の配列が必要です');
  return values.map(required);
}

// 未解決の先行作業を数え、先頭から取り除けない工程が残ったら循環している。
function validate(items) {
  const successors = new Map(items.map(({ id }) => [required(id), []]));
  if (successors.size !== items.length) throw new Error('ID が重複しています');
  const counts = new Map();
  const ready = [];
  for (const { id, dependsOn } of items) {
    const dependencies = list(dependsOn);
    if (new Set(dependencies).size !== dependencies.length)
      throw new Error('依存先が重複しています');
    for (const dependency of dependencies) {
      if (!successors.has(dependency)) throw new Error('計画内に依存先がありません');
      successors.get(dependency).push(id);
    }
    counts.set(id, dependencies.length);
    if (!dependencies.length) ready.push(id);
  }
  for (const id of ready) {
    for (const next of successors.get(id)) {
      counts.set(next, counts.get(next) - 1);
      if (!counts.get(next)) ready.push(next);
    }
  }
  if (ready.length !== items.length) throw new Error('依存関係が循環しています');
}

export function progress(tasks) {
  const counts = Object.fromEntries(statuses.map((status) => [status, 0]));
  const done = new Set(tasks.filter((task) => task.status === 'done').map((task) => task.id));
  const rows = tasks.map((task) => {
    counts[task.status]++;
    return { ...task, blockedBy: task.dependsOn.filter((id) => !done.has(id)) };
  });
  return {
    tasks: rows,
    total: rows.length,
    counts,
    // 100% は全件完了のときだけ、0% は完了が1件もないときだけにする。画面側の completionRate と同じ。
    percent: counts.done ? Math.max(1, Math.floor((100 * counts.done) / rows.length)) : 0,
    resume: rows.filter((task) => task.checkpoint),
  };
}

export function changeTasks(plan, current, input, createId) {
  const tasks = structuredClone(current);
  const task = tasks.find((row) => row.id === input.taskId);
  function create(title, stepId = null) {
    return {
      id: createId('TASK'),
      title: required(title),
      planId: plan.id,
      stepId,
      specIds: [...plan.specIds],
      status: 'pending',
      dependsOn: [],
      checkpoint: null,
    };
  }

  function setDescription(row) {
    if (!Object.hasOwn(input, 'description')) return;
    if (typeof input.description !== 'string')
      throw new Error('作業内容は文字列で指定してください。');
    row.description = input.description;
  }

  switch (input.action) {
    case 'generate': {
      validate(plan.steps);
      const byStep = new Map(tasks.filter((row) => row.stepId).map((row) => [row.stepId, row]));
      const ordered = plan.steps.map((step) => byStep.get(step.id) ?? create(step.title, step.id));
      const ids = new Map(ordered.map((row) => [row.stepId, row.id]));
      for (const [index, row] of ordered.entries()) {
        if (!byStep.has(row.stepId)) {
          const step = plan.steps[index];
          row.dependsOn = step.dependsOn.map((id) => ids.get(id));
        }
      }
      const extra = tasks.filter((row) => !ids.has(row.stepId));
      tasks.splice(0, tasks.length, ...ordered, ...extra);
      break;
    }
    case 'create': {
      const added = { ...create(input.title), dependsOn: list(input.dependsOn ?? []) };
      setDescription(added);
      tasks.push(added);
      break;
    }
    case 'delete':
    case 'update':
    case 'pause':
    case 'resume':
      if (!task) throw new Error('計画内にタスクがありません');
      if (input.action === 'delete') {
        tasks.splice(tasks.indexOf(task), 1);
      } else if (input.action === 'update') {
        setDescription(task);
        if ('title' in input) task.title = required(input.title);
        if ('dependsOn' in input) task.dependsOn = list(input.dependsOn);
        if ('status' in input) {
          if (!statuses.includes(input.status)) throw new Error('無効な状態です');
          if (task.checkpoint) throw new Error('先に作業を再開してください');
          task.status = input.status;
        }
      } else if (input.action === 'pause') {
        if (task.status !== 'in_progress') throw new Error('作業中のタスクを指定してください');
        const checkpoint = { checked: list(input.checked), remaining: list(input.remaining) };
        if (task.checkpoint && !isDeepStrictEqual(task.checkpoint, checkpoint))
          throw new Error('中断記録が異なります。保存済みの内容を確認して再開してください');
        task.checkpoint ??= checkpoint;
      } else {
        if (!task.checkpoint) throw new Error('中断記録がありません');
        task.checkpoint = null;
      }
      break;
    default:
      throw new Error('不明な操作です');
  }
  validate(tasks);
  if (progress(tasks).tasks.some((row) => row.status !== 'pending' && row.blockedBy.length))
    throw new Error('先行作業が未完了です');
  return tasks;
}

export function indexTask(project, task, trace, isNew) {
  const { id, title, specIds, status, planId, stepId, description } = task;
  trace.upsertRecord(project, {
    id,
    title,
    specIds,
    status,
    planId,
    stepId,
    ...(description === undefined ? {} : { description }),
  });
  if (isNew) trace.linkRecords(project, { fromId: planId, toId: id, relation: 'hasTask' });
}
