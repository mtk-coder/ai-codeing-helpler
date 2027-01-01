import { fixture, reply } from './ai-provider.mjs';
import { clear } from './chat-candidates.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';

// 矛盾の修正の試験で使う合成の案件。根拠は E1〜E3 が仕様書、E4 が設計書、E5・E6 が観点表、E7 が規約。
export const code = 'export function price(count, unit) {\n  return count * unit * 0.8;\n}\n';
export const spec = [
  '# 料金の仕様',
  '',
  '## 割引',
  '10個以上の注文は10%引きにする。',
  '端数は切り捨てる。',
  '',
  '## 送料',
  '5,000円以上の注文は送料を無料にする。',
].join('\n');
export const request = '割引の計算を直してください。\n10個以上の注文は20%引きにします。\n送料は3,000円以上で無料にします。';

const finding = (part, evidenceIds, quotes, more = {}) => ({
  status: 'conflict',
  part,
  evidenceIds,
  impact: part + 'の金額が変わります',
  question: part + 'はどちらが正しいですか',
  resolution: part + 'を仕様書にそろえる',
  reason: '指示と仕様書で' + part + 'の条件が違うため',
  quotes,
  ...more,
});
export const conflicted = {
  status: 'conflict',
  candidates: [],
  findings: [
    finding('割引率', ['E1', 'E5'], [
      { from: 'request', text: '10個以上の注文は20%引きにします。' },
      { from: 'price.js', text: '  return count * unit * 0.8;' },
    ]),
    finding('送料', ['E3'], [{ from: 'request', text: '送料は3,000円以上で無料にします。' }]),
    finding('端数', ['E2'], [{ from: 'request', text: '端数は四捨五入' }], { status: 'ambiguous' }),
  ],
};
export const resolved = {
  ...clear,
  candidates: clear.candidates.map((c) => ({
    ...c,
    targets: [{ path: 'price.js', functionName: 'price' }],
    evidenceIds: ['E1', 'E2', 'E3', 'E4', 'E5', 'E7'],
  })),
};

export function addSources(project) {
  const documents = [
    { id: 'SPEC-a', type: 'SPEC', title: '料金仕様書', content: spec, specIds: ['SPEC-a'], sourceIds: [] },
    {
      id: 'DESIGN-a',
      type: 'DESIGN',
      title: '料金設計書',
      content: '# 料金計算\n割引は price.js で計算する。',
      specIds: ['SPEC-a'],
      sourceIds: ['SPEC-a'],
    },
  ];
  const table = {
    id: 'CHECKLIST-a',
    purpose: 'implementation',
    title: '料金の観点表',
    items: [
      { id: 'ITEM-a', text: '割引率が10%であること' },
      { id: 'ITEM-b', text: '送料の境界を確認すること' },
    ],
  };
  project.documents = documents;
  project.checklists = [table];
  project.records.push(
    ...documents.map(({ id, title, specIds }) => ({ id, title, specIds })),
    { id: table.id, title: table.title, specIds: [] },
  );
  for (const t of [...project.tasks, ...project.records.filter((r) => r.id.startsWith('TASK-'))])
    t.specIds = ['SPEC-a'];
}

export function useKey(t, name = 'synthetic-conflict-only') {
  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = name;
  t.after(() => {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  });
}

// 実際と同じ送信確認を通して、模擬AIの照合結果を登録する。
export async function conflictProject(t) {
  const { handle } = await import('../../app/server/ai-rules.mjs');
  const { c, file, input } = fixture(t, code, 'price.js');
  useKey(t);
  updateProjects(c, (db) => {
    db.selectionRevision ??= 0;
    addSources(db.projects[0]);
    // 実装支援の画面が表示する分析の項目も、実際の結果と同じ形でそろえる。
    const analysis = db.projects[0].impacts['TASK-a'];
    analysis.direct = [{ file: 'price.js', symbols: ['price'] }];
    Object.assign(analysis, { risk: '低', reasons: ['変更対象'], features: [], documents: [], tests: [], edges: [] });
  });
  const url = new URL('http://localhost/api/ai-rules/instructions?chat');
  async function compare(answer = conflicted, text = request) {
    const body = { ...input, request: text, targetPaths: ['price.js'], chatStage: 'compare' };
    const post = (extra) =>
      handle({ c, url, method: 'POST', body: { ...body, ...extra } }, undefined, undefined, async () =>
        answer instanceof Response ? answer : reply(answer),
      );
    const { previewId } = post({ action: 'preview' });
    const { confirmation } = post({ action: 'providerPreview', previewId });
    return post({ action: 'send', previewId, confirmation, approved: true });
  }
  return { c, file, compare };
}
