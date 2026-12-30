export const candidate = {
  approach: '表現を簡潔にする',
  targets: [{ path: 'note.txt', functionName: 'ファイル全体' }],
  evidenceIds: ['E1', 'E2', 'E3'],
  reason: '仕様の見出しに合わせる',
  risk: '参照の変更',
  tests: ['表示確認'],
  recommendation: '変更範囲が小さい',
};
export const clear = {
  status: 'clear',
  findings: [],
  candidates: [candidate, { ...candidate, approach: '別案の表現', recommendation: '影響が大きい' }],
};
export const problem = (status) => ({
  status,
  candidates: [],
  findings: [
    {
      status,
      part: '保存条件',
      evidenceIds: ['E1'],
      impact: '空欄保存',
      question: '空欄を許可しますか',
      resolution: '必須にする',
    },
  ],
});
export function answer(patch, reasons) {
  return {
    candidateId: 'C1',
    patch,
    blocks: reasons.map((reason, hunkIndex) => ({
      path: 'note.txt',
      hunkIndex,
      functionName: 'ファイル全体',
      evidenceIds: candidate.evidenceIds,
      checks: candidate.evidenceIds.map(() => ({
        ok: true,
        difference: '見出しを短縮した',
        fix: '不要',
      })),
      reason,
      impact: '表示',
      tests: ['表示確認'],
      beforeFlow: { nodes: [{ id: 'a', label: '変更前', changed: true }], edges: [] },
      afterFlow: { nodes: [{ id: 'a', label: '変更後', changed: true }], edges: [] },
    })),
  };
}
export function attachSpec(project) {
  const spec = {
    id: 'SPEC-a',
    type: 'SPEC',
    title: '仕様',
    content: '見出しを短くする',
    attachments: [{ name: '原本を送信しない' }],
  };
  project.documents = [spec];
  project.records.push(spec);
  for (const t of [...project.tasks, ...project.records.filter((t) => t.id.startsWith('TASK-'))])
    t.specIds = [spec.id];
}
