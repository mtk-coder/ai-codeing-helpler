// 旧形式は所属IDを持たない。明示された所属が異なる行は判断材料にしない。
export function localRows(project, rows = []) {
  return rows.filter(
    (row) =>
      row &&
      !row.deleted &&
      !row.deletedAt &&
      (!Object.hasOwn(row, 'projectId') || row.projectId === project.id),
  );
}

// 同順位では登録順。中断中や提案済みの作業を再開しない。
export function suggestNextTask(project) {
  const tasks = localRows(project, project.tasks);
  const plans = new Set(localRows(project, project.plans).map((p) => p.id));
  const proposed = new Set(
    localRows(project, project.records)
      .filter((r) => r.id.startsWith('CHANGE-') && r.status === 'proposed')
      .map((r) => r.taskId),
  );
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const valid = (t) => t && plans.has(t.planId) && !t.checkpoint && !proposed.has(t.id);
  for (const status of ['in_progress', 'pending']) {
    for (const task of tasks) {
      if (
        task.status !== status ||
        !valid(task) ||
        !Array.isArray(task.dependsOn) ||
        !task.dependsOn.every((id) => {
          const prior = byId.get(id);
          return valid(prior) && prior.planId === task.planId && prior.status === 'done';
        })
      )
        continue;
      const count = task.dependsOn.length;
      return {
        taskId: task.id,
        planId: task.planId,
        reason:
          (status === 'in_progress' ? '作業中のため継続を優先' : '未着手') +
          '・' +
          (count ? '先行' + count + '件はすべて完了' : '先行タスクなし'),
      };
    }
  }
  return null;
}
