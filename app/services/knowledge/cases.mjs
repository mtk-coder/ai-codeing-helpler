const categories = ['review', 'security', 'test', 'bug', 'ai'];

function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + 'を入力してください。');
  return value.trim();
}

// 共通レコードには判定結果がないため、各機能が保存した出典も照合する。
function findingCategory(project, source, currentCases) {
  const { id } = source;
  if (id.startsWith('INSPECTION-')) {
    const run = project.inspections?.find((r) => r.id === id);
    if (
      ['review', 'security', 'test'].includes(run?.purpose) &&
      run.items.some((item) => item.status === 'fail')
    )
      return run.purpose;
  }
  if (
    id.startsWith('SEC-') &&
    project.security?.results.some((r) => r.id === id && r.findings.length > 0)
  )
    return 'security';
  if (
    id.startsWith('TEST-') &&
    currentCases?.().some(
      (row) => row.id === id && row.needsReview === false && row.status === 'failed',
    )
  )
    return 'test';
  if (
    id.startsWith('RUN-') &&
    source.historical === true &&
    project.testCases?.some(
      (row) =>
        row.id === source.caseId && row.runs?.some((r) => r.id === id && r.status === 'failed'),
    )
  )
    return 'test';
}

export function register(
  project,
  input,
  { createId, upsertRecord, linkRecords, searchView },
  currentCases,
) {
  const { category } = input;
  if (!categories.includes(category)) throw new Error('種別が不正です。');
  const title = required(input.title, '現象・指摘');
  const cause = required(input.cause, '原因');
  const solution = required(input.solution, '対策');
  const optional = ['ai', 'bug'].includes(category);
  const manual = optional && !String(input.sourceId ?? '').trim();
  const sourceId = manual ? null : required(input.sourceId, '出典ID');
  // テストと履歴は関連検索で追跡できるものだけを許可し、旧版の余分な仕様を引き継がない。
  const index = /^(TEST|RUN)-/.test(sourceId) ? searchView(project) : project;
  const source = index.records.find((r) => r.id === sourceId);
  if (!manual) {
    const kind = source && findingCategory(project, source, currentCases);
    if (!kind || (!optional && kind !== category))
      throw new Error('種別に対応する指摘・失敗の出典 ID を指定してください。');
  }
  const id = createId('KNOWLEDGE');
  const entry = upsertRecord(project, {
    id,
    type: 'knowledge',
    category,
    title,
    cause,
    solution,
    sourceId,
    specIds: source?.specIds ?? [],
    proposal: '「' + title + '」の再発を防ぐため、次の対策を確認したか：' + solution,
  });
  if (sourceId) linkRecords(project, { fromId: sourceId, toId: id, relation: 'derivedKnowledge' });
  return entry;
}

const normalize = (value) => value.normalize('NFKC').toLowerCase().trim();
// 分かち書きのない日本語でも、連続する2文字の重なりで類似事例を探す。
export function search(project, query) {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const entries = project.records.filter((r) => r.type === 'knowledge').reverse();
  if (!terms.length) return entries;
  const pairs = new Set();
  for (const term of terms) {
    const chars = Array.from(term);
    if (chars.length === 1) pairs.add(term);
    for (let i = 1; i < chars.length; i++) pairs.add(chars[i - 1] + chars[i]);
  }
  return entries
    .map((entry) => {
      const { id, title, cause, solution, sourceId, specIds } = entry;
      const text = normalize([title, cause, solution].join('\n'));
      const ids = normalize([id, sourceId, ...specIds].join('\n'));
      const hits = terms.filter((t) => text.includes(t) || ids.includes(t)).length;
      const overlap = [...pairs].filter((p) => text.includes(p)).length / pairs.size;
      return { entry, score: hits + overlap, match: hits > 0 || overlap >= 0.4 };
    })
    .filter((r) => r.match)
    .sort((a, b) => b.score - a.score)
    .map((r) => r.entry);
}
