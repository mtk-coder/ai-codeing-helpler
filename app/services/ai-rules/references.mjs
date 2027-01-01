import { enabled, taskSourcesAllowed } from '../review/tools.mjs';
import { fingerprint } from '../../core/chat-plan.mjs';

const permission = {
  タスク: 'get_task',
  仕様書: 'search_spec',
  設計書: 'search_design',
  観点表: 'get_viewpoints',
  規約: 'get_rules',
};
const purposes = {
  implementation: '実装',
  review: 'レビュー',
  security: 'セキュリティ',
  test: 'テスト',
};

// 相談と実装依頼で共用する資料一覧。索引外・別案件・重複した行を除く。
export function documentRows(project) {
  const rows = new Map();
  const indexed = new Set(project.records.map((r) => r.id));
  function add(row, kind, content, title = row.title) {
    if (
      !indexed.has(row.id) ||
      row.deleted ||
      row.deletedAt ||
      (row.projectId !== undefined && row.projectId !== project.id)
    )
      return;
    const allowed =
      enabled(project, permission[kind]) &&
      (kind !== 'タスク' || !row.specChange || taskSourcesAllowed(project, row.id));
    // 質問だけの送信には現在のタスクの存在確認が必要。オフ時は本文・名称を読まない。
    rows.set(
      row.id,
      rows.has(row.id)
        ? null
        : { id: row.id, kind, allowed, ...(allowed ? { title, content: content(row) } : {}) },
    );
  }
  for (const row of project.tasks ?? []) add(row, 'タスク', (r) => r.description ?? '');
  for (const row of project.documents ?? [])
    if (['SPEC', 'DESIGN'].includes(row.type))
      add(row, row.type === 'SPEC' ? '仕様書' : '設計書', (r) => r.content);
  for (const table of project.checklists ?? []) {
    if (project.retiredChecklistIds?.includes(table.id) || typeof table.title !== 'string') continue;
    add(
      table,
      '観点表',
      ({ items }) =>
        items
          .filter((item) => !item.deleted && !item.deletedAt)
          .map((item) => item.text)
          .join('\n'),
      table.title + '（' + (purposes[table.purpose] ?? '用途未設定') + '）',
    );
  }
  for (const row of project.aiRules?.rules ?? []) add(row, '規約', (r) => r.text);
  return rows;
}

export const documentText = ({ kind, title, content }) => kind + '　' + title + '\n' + content;

// 工程集計や次の作業は実装操作そのもので変わる。実装依頼では版を固定できる資料だけを扱う。
export function referenceDocuments(project, ids) {
  const rows = documentRows(project);
  return ids.map((id) => {
    const item = rows.get(id);
    if (!item)
      throw new Error('実装依頼に添付できない資料です。履歴・設定を更新して選び直してください。');
    if (!item.allowed)
      throw new Error(permission[item.kind] + ' がオフです。Tool設定で有効にしてください。');
    if (typeof item.title !== 'string' || typeof item.content !== 'string')
      throw new Error('添付する資料の本文を確認できません。');
    return { label: item.kind + '「' + item.title + '」', text: documentText(item) };
  });
}

export const documentsVersion = (project, ids) =>
  fingerprint(referenceDocuments(project, ids).map((item) => item.text));
