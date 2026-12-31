// 同順位では登録順。中断中や提案済みの作業を再開しない。
export function suggestNextTask(project) {
  const tasks = project.tasks ?? [];
  const plans = new Set((project.plans ?? []).map((p) => p.id));
  const proposed = new Set(
    project.records
      .filter((r) => r.id.startsWith('CHANGE-') && r.status === 'proposed')
      .map((r) => r.taskId),
  );
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const valid = (t) =>
    t &&
    plans.has(t.planId) &&
    !t.deleted &&
    !t.deletedAt &&
    (!t.projectId || t.projectId === project.id) &&
    !t.checkpoint &&
    !proposed.has(t.id);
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
