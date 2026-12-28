const types = new Set(['DESIGN', 'FLOW', 'SEQ', 'CLASS']);
const nonempty = (value) => typeof value === 'string' && value.trim() !== '';

// 参照元から派生資料へだけ進む。共有設計の別の親仕様には戻らない。
function relatedDocuments(documents, specId) {
  const spec = documents.find((doc) => doc.type === 'SPEC' && doc.id === specId);
  if (!nonempty(specId) || !spec) throw new Error('対象の仕様書がありません。');
  const children = new Map();
  const found = new Map([[specId, spec]]);
  for (const doc of documents) {
    if (!types.has(doc.type)) continue;
    if (doc.specIds?.includes(specId)) found.set(doc.id, doc);
    for (const parent of doc.sourceIds ?? []) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(doc);
    }
  }
  // Map の反復中に追加した資料も一度ずつ訪問する。
  for (const id of found.keys()) {
    for (const doc of children.get(id) ?? []) found.set(doc.id, doc);
  }
  return found;
}

function position(id, content, line, { allowDeleted = false } = {}) {
  if (typeof content !== 'string' || !Number.isSafeInteger(line) || line < 1)
    throw new Error('本文と1始まりの行番号を指定してください。');
  const lines = content.split(/\r\n?|\n/);
  if (!allowDeleted && line > lines.length + 1) throw new Error('行番号が本文の範囲外です。');
  return { id, line, text: lines[line - 1] ?? null };
}

function compare(docs, rule) {
  const { fromId, fromLine, toId, toLine, code, expected, sourceText } = rule;
  const doc = docs.get(fromId);
  if (!doc) throw new Error('関連する資料を比較元に指定してください。');
  const hasSource = sourceText !== undefined;
  if (hasSource && (!nonempty(sourceText) || /[\r\n]/.test(sourceText)))
    throw new Error('根拠には変更前の1行を指定してください。');
  const source = position(fromId, doc.content, fromLine, { allowDeleted: hasSource });
  if (!hasSource && !nonempty(source.text)) throw new Error('比較元の記述がありません。');

  let target;
  if (code !== undefined) {
    if (toId !== undefined || !nonempty(code?.path))
      throw new Error('コードのパスを指定してください。');
    const start = code.startLine ?? 1;
    if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(toLine))
      throw new Error('コードの行番号が不正です。');
    const { text } = position(code.path, code.content, toLine - start + 1);
    target = { path: code.path, line: toLine, text };
  } else {
    const design = docs.get(toId);
    if (doc.type !== 'SPEC' || design?.type !== 'DESIGN')
      throw new Error('仕様書に関連する設計書を比較先に指定してください。');
    target = position(toId, design.content, toLine);
  }

  // 表現が異なる場合は、期待値を決めた時点の根拠も確認する。
  if (expected !== undefined && (!nonempty(expected) || /[\r\n]/.test(expected) || !hasSource))
    throw new Error('期待する1行と根拠の記述を指定してください。');
  if (hasSource && sourceText !== source.text)
    return {
      source,
      target,
      status: 'stale',
      difference: '比較元の記述が変わりました。',
      suggestion: '現在の記述に合わせて比較位置と期待値を見直してください。',
    };
  const wanted = expected ?? source.text;
  if (target.text?.trim() === wanted.trim()) return { source, target, status: 'match' };
  const missing = !nonempty(target.text);
  return {
    source,
    target,
    status: missing ? 'missing' : 'different',
    expected: wanted,
    difference: missing ? '該当行に記述がありません。' : '該当行が期待する記述と異なります。',
    suggestion:
      target.line +
      '行目に「' +
      wanted +
      '」を' +
      (missing ? '追加してください。' : '反映してください。'),
  };
}

export function checkConsistency(project, { specId, checks = [] }) {
  if (!Array.isArray(checks)) throw new Error('checks は配列で指定してください。');
  const docs = relatedDocuments(project.documents ?? [], specId);
  const results = checks.map((rule) => compare(docs, rule));
  const checked = new Set();
  for (const result of results) {
    if (result.status === 'stale') continue;
    checked.add(result.source.id);
    if (result.target.id) checked.add(result.target.id);
  }
  const related = [...docs.values()]
    .filter((doc) => doc.id !== specId)
    .map(({ id, type, title, specIds, sourceIds }) => ({ id, type, title, specIds, sourceIds }));
  return {
    projectId: project.id,
    specId,
    related,
    results,
    uncheckedIds: [...docs.keys()].filter((id) => !checked.has(id)),
  };
}
