import { digest } from '../../core/patch.mjs';
import { generateCases } from './cases.mjs';

export const proposalTool = {
  name: 'generate_test_cases',
  description: 'テスト候補を作成',
  requirement: 'テスト管理のみ',
  detail:
    '選んだ変更案と設計の共通仕様・設計本文・テスト観点から、正常系・異常系・境界値の手順と期待結果を抽出します。例　整数 1〜10 の下限は 1。選択・確認した候補だけ未実施で登録します。外部送信・ファイル変更・テスト実行なし。オフ時は候補の作成と登録を停止し、チャットには影響しません。',
};
const hash = (value) => digest(JSON.stringify(value));
const unknown = '未確認';

export function sourceVersion(project, specIds) {
  return hash(
    specIds.map((id) => project.documents?.find((d) => d.id === id && d.type === 'SPEC')),
  );
}

// 同じ項目に異なる記載がある場合は、どちらかを正解として採用しない。
function facts(documents) {
  const fields = new Map();
  const sources = [];
  for (const doc of documents) {
    if (!doc?.content?.trim()) throw new Error('仕様・設計の本文を確認してください。');
    const lines = doc.content.split(/\r?\n/);
    let first;
    let found = false;
    for (const [i, line] of lines.entries()) {
      const text = line.trim();
      if (!text) continue;
      const source = { id: doc.id, title: doc.title, line: i + 1, text: text.slice(0, 240) };
      first ??= source;
      const match =
        /^(?:[-*]\s*)?(前提条件|手順|整数範囲|(?:正常系|異常系|境界値)(?:入力)?)(?:の期待結果)?[：:]\s*(.*)$/u.exec(
          text,
        );
      if (!match) continue;
      if (text.length > 240 || sources.length >= 32)
        throw new Error('条件は1行240文字以内、合計32行以内に整理してください。');
      const [, key, value] = match;
      const values = fields.get(key) ?? new Set();
      values.add(value || unknown);
      fields.set(key, values);
      sources.push(source);
      found = true;
    }
    if (!found) sources.push(first);
  }
  const field = (key) => (fields.get(key)?.size === 1 ? [...fields.get(key)][0] : unknown);
  return { sources, field, fields };
}

// 範囲を省略した場合だけ、分類別の自由記述を代わりに使える。
function integerRange(fields) {
  const ranges = fields.get('整数範囲');
  if (!ranges) return {};
  if (ranges.size !== 1) return { reason: '整数範囲の記載が矛盾しています。' };
  const match = /^(-?\d+)\s*(?:〜|～|~|\.\.)\s*(-?\d+)$/.exec([...ranges][0]);
  const [min, max] = match ? match.slice(1).map(Number) : [];
  if (![min, max, min - 1, max + 1].every(Number.isSafeInteger) || min > max)
    return { reason: '整数範囲が不正です。書式と上下限を確認してください。' };
  return { min, max };
}

function inputIssue(fields, { min, max, reason }, category) {
  if (reason) return reason;
  const label = category + '入力';
  const values = fields.get(label);
  if (!values) return;
  if (values.size !== 1) return label + 'の記載が矛盾しています。';
  if (min === undefined) return;
  const text = [...values][0];
  const value = Number(text);
  if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(value))
    return label + 'を整数として確認できません。';
  const inside = min <= value && value <= max;
  const agrees =
    category === '正常系'
      ? inside
      : category === '異常系'
        ? !inside
        : value === min || value === max;
  if (!agrees) return label + 'が整数範囲と矛盾しています。';
}

function proposalFacts(project, specId, designId) {
  const docs = [specId, designId].map((id, i) =>
    project.documents?.find((d) => d.id === id && d.type === (i ? 'DESIGN' : 'SPEC')),
  );
  const { sources, field, fields } = facts(docs);
  const range = integerRange(fields);
  return { docs, sources, field, range, issue: (category) => inputIssue(fields, range, category) };
}

// 保存時の incomplete が false でも、旧版が見落とした矛盾を現在の資料で検査する。
export function proposalIssue(project, row) {
  if (!row.proposal) return;
  try {
    return proposalFacts(project, row.specIds[0], row.designId).issue(row.proposal.category);
  } catch {
    // 旧資料が現在の抽出上限を超えていても、他のケースと実行履歴を表示する。
    return '資料の条件を再確認できません。記載内容と行数を確認してください。';
  }
}

export function generateTestCases(
  project,
  { designId, changeId, kind },
  specIds,
  items,
  revision = 0,
) {
  if (items.length !== 1 || specIds.length !== 1)
    throw new Error('共通仕様と確認項目を各1件選んでください。');
  const { docs, sources, field, range, issue } = proposalFacts(project, specIds[0], designId);
  const specVersion = sourceVersion(project, specIds);
  const { min, max } = range;
  const examples =
    min !== undefined
      ? [
          ['正常系', Math.floor(min / 2 + max / 2), '範囲内の値'],
          ['異常系', max + 1, '上限を超える値'],
          ['異常系', min - 1, '下限を下回る値'],
          ['境界値', min, '下限'],
          ...(max === min ? [] : [['境界値', max, '上限']]),
        ]
      : [
          ['正常系', field('正常系入力'), '仕様を満たす値'],
          ['異常系', field('異常系入力'), '仕様に違反する値'],
          ['境界値', field('境界値入力'), '許容範囲の端とその前後'],
        ];
  const item = items[0];
  const version = hash([project.id, changeId, docs, item, kind]);
  const change = project.records.find((r) => r.id === changeId);
  return examples.map(([category, input, condition]) => {
    const expected = field(category);
    const scenario = {
      title: category + ' · ' + item.text + '（' + condition + '）',
      precondition: field('前提条件'),
      input,
      expected,
      itemId: item.id,
      kinds: [kind],
      steps: [
        condition + 'を用意する（' + input + '）',
        '操作：' + field('手順'),
        '結果を照合する（' + expected + '）',
      ],
    };
    const [row] = generateCases([scenario], items);
    const reason = issue(category);
    const proposal = {
      category,
      sources,
      specVersion,
      ...(reason ? { reason } : {}),
      incomplete:
        Boolean(reason) ||
        [input, expected, scenario.precondition, field('手順')].includes(unknown),
    };
    const identity = hash([version, row, proposal]);
    return {
      ...row,
      proposal: {
        ...proposal,
        identity,
        key: hash([identity, change, revision]),
      },
    };
  });
}

export function selectProposals(cases, { confirmed, selected }) {
  if (
    confirmed !== true ||
    !Array.isArray(selected) ||
    !selected.length ||
    new Set(selected).size !== selected.length
  )
    throw new Error('候補を選択し、内容を確認してください。');
  const rows = cases.filter((row) => selected.includes(row.proposal.key));
  if (rows.length !== selected.length)
    throw new Error('候補が変更されました。再作成してください。');
  return rows;
}
