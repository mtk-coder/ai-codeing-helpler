export function el(tag, value, className) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}

export function buttonRow(button, descriptionId, ...details) {
  const row = el('div');
  const description = el('div');
  description.id = descriptionId;
  description.append(...details);
  button.setAttribute('aria-describedby', descriptionId);
  row.append(button, description);
  return row;
}

export function showGeneration(node, generation, projectId) {
  if (!generation || generation.projectId !== projectId) return;
  const { count, planIds } = generation;
  node.append(' 未着手タスクを' + count + '件作成しました。');
  if (!planIds.length) {
    node.append(' 新しい仕様の要件を登録するとタスクを作成します。');
    return;
  }
  for (const [i, planId] of planIds.entries()) {
    const link = el('a', 'タスク一覧' + (planIds.length > 1 ? ' ' + (i + 1) : '') + 'を開く');
    link.href = '/tasks?' + new URLSearchParams({ projectId, planId }) + location.hash;
    if (planIds.length > 1 && generation.planTitles?.[i])
      link.title = generation.planTitles[i] + ' ・ ' + planId;
    node.append(' ', link);
  }
}
