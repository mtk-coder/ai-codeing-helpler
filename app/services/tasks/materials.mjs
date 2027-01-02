import { digest } from '../../core/patch.mjs';
import { createPlan, registerStep } from '../design/catalog.mjs';
import { changeTasks, indexTask } from './plan.mjs';

// 長大な資料の派生データを制限し、残りは人が確認する。
const limit = 256;
function shorten(text, length) {
  return text.length <= length ? text : text.slice(0, length).toWellFormed() + '…';
}

// Excel 取込の TSV は引用されたセル内にも改行を含む。
function* sourceRows(content, maxLine) {
  let start = 1,
    line = 0,
    joined = '',
    quoted = false;
  for (const [raw] of content.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    if (!raw) break;
    line++;
    if (line > maxLine) {
      yield { line, raw: '' };
      return;
    }
    if (raw.includes('"')) {
      for (let i = 0; i < raw.length; i++) {
        if (raw[i] !== '"') continue;
        if (!quoted) quoted = i === 0 || raw[i - 1] === '\t';
        else if (raw[i + 1] === '"') i++;
        else quoted = false;
      }
    }
    joined += raw;
    if (quoted) continue;
    yield { line: start, raw: joined };
    start = line + 1;
    joined = '';
  }
  if (joined) yield { line: start, raw: joined };
}

// 仕様書の1行を要件の文として読む。見出し、コード、空行などは undefined。
// 表の見出しは heading を true にして返す。
function unitReader() {
  let fence = false;
  return (raw) => {
    const value = raw.trim();
    if (/^(`{3}|~~~)/.test(value)) fence = !fence;
    if (!value || fence || /^(?:#|~~~|`{3}|<!--|[-| :]+$)/.test(value)) return;
    const text = value
      .replace(/^(?:[-*+・]|\d+[.)])\s*(?:\[[ xX]\]\s*)?/, '')
      .replace(/^\||\|$/g, '')
      .trim()
      .split(/[|\t]+/)
      .map((s) =>
        s
          .trim()
          .replace(/^"([\s\S]*)"$/, '$1')
          .replaceAll('""', '"'),
      )
      .join(' / ');
    if (!text) return;
    const heading = /^(?:ID|番号|No\.?|要件ID|項番|要件|項目) \/ /i.test(text);
    const code = /^(?:[A-Z]+[-_]\d+|要件[-ー]?\d+)(?=\s|[:：])/i.exec(text)?.[0];
    return { value, text, code, heading };
  };
}
const undecided = (text) => /未定|未確定|要確認|不明|TBD|[?？]|\[数式\]/i.test(text);

// 要件の一覧で使う全行の読み取り。タスクと違い、行数と件数で打ち切らず、重複もそのまま返す。
export function* specRows(content) {
  const read = unitReader();
  for (const { raw, line } of sourceRows(content, Infinity)) {
    const row = read(raw);
    yield row ? { ...row, line, raw, unclear: undecided(row.text) } : { line, raw };
  }
}

const lineLimit = 10000;
function units(content) {
  const rows = new Map();
  const read = unitReader();
  for (const { raw, line } of sourceRows(content, lineLimit)) {
    if (line > lineLimit || rows.size >= limit) {
      rows.set('overflow', {
        line,
        title: '要確認：残りの要件を分割する',
        description: '元資料の残りを確認してください。',
      });
      break;
    }
    const row = read(raw);
    if (!row || row.heading) continue;
    const { value, text, code } = row;
    const key = code ?? digest(text);
    if (rows.has(key)) {
      const prior = rows.get(key);
      if (code && prior.description !== text && !prior.title.startsWith('要確認：'))
        prior.title = '要確認：要件IDの重複 ・ ' + prior.title;
      continue;
    }
    const unclear = text.length > 1200 || undecided(text);
    rows.set(key, {
      line,
      anonymous: !code,
      excerpt: shorten(value, 1200),
      title: (unclear ? '要確認：' : '') + shorten(text.replace(/[\r\n]+/g, ' '), 72),
      description: shorten(text, 1200),
    });
  }
  if (!rows.size)
    rows.set('empty', {
      line: 1,
      title: '要確認：仕様の作業内容を確認する',
      description: '具体的な要件を元資料で確認してください。',
    });
  return rows;
}

export function generationResult(
  project,
  item,
  plans = project.plans?.filter((p) => p.material) ?? [],
  count = 0,
) {
  return {
    ...item,
    taskGeneration: {
      projectId: project.id,
      count,
      planIds: plans.map((p) => p.id),
      planTitles: plans.map((p) => p.title),
    },
  };
}

// 既存の保存ロック内で、検証・正本・生成結果・再送記録をまとめて確定する。
export function registerOnce(project, kind, body, registrationId, save) {
  if (body.action !== 'create') return save();
  const fingerprint = digest(JSON.stringify([kind, body]));
  // 旧クライアントの仕様作成は完全に同じ要求だけを再送とみなす。
  if (registrationId === undefined && kind !== 'spec') return save();
  if (registrationId !== undefined && !/^[a-zA-Z0-9_-]{1,100}$/.test(registrationId))
    throw new Error('登録操作IDが不正です。');
  const key = registrationId === undefined ? 'legacy:' + fingerprint : registrationId;
  const previous = project.registrations?.find((r) => r.key === key);
  if (previous) {
    const rows =
      kind === 'spec'
        ? project.documents
        : kind === 'rule'
          ? project.aiRules?.rules
          : project.checklists;
    const item = rows?.find((row) => row.id === previous.id);
    if (
      previous.fingerprint !== fingerprint ||
      !item ||
      digest(JSON.stringify(item)) !== previous.saved
    )
      throw new Error('登録操作の内容が異なるか、資料が変更されています。再読込してください。');
    const plans =
      kind === 'spec'
        ? project.plans.filter((p) => p.material && p.sourceIds[0] === item.id)
        : undefined;
    return generationResult(project, item, plans);
  }
  const result = save();
  const saved = { ...result };
  delete saved.taskGeneration;
  (project.registrations ??= []).push({
    key,
    fingerprint,
    id: result.id,
    saved: digest(JSON.stringify(saved)),
  });
  return result;
}

export function generateSpec(project, doc, previous, trace) {
  let plan = project.plans?.find((p) => p.material && p.sourceIds[0] === doc.id);
  if (previous?.content === doc.content) return generationResult(project, doc, plan ? [plan] : []);
  const before = previous?.content ? units(previous.content) : new Map();
  const next = units(doc.content);
  const known = new Set(plan?.material.keys ?? before.keys());
  // 消えた行との対応を推測しない。新旧の対応が不明な行はすべて未着手で残す。
  const removed = [...before].some(([key, row]) => row.anonymous && !next.has(key));
  const added = [];
  for (const [key, row] of next) {
    if (known.has(key)) continue;
    known.add(key);
    if (removed && row.anonymous && !row.title.startsWith('要確認：'))
      row.title = '要確認：' + row.title;
    added.push(row);
  }
  if (plan) {
    plan.material.keys = [...known];
    // 既存の作業には触れず、当初の抜粋と現行仕様の照合を促す。
    if ([...before].some(([key, row]) => row.description !== next.get(key)?.description))
      plan.material.review = true;
  }
  if (!added.length) return generationResult(project, doc, plan ? [plan] : []);
  let steps;
  if (!plan) {
    plan = createPlan(
      project,
      { title: '仕様から自動作成 ・ ' + shorten(doc.title, 80), sourceIds: [doc.id], steps: added },
      trace,
    );
    plan.material = { keys: [...known] };
    steps = plan.steps;
  } else {
    steps = added.map(({ title }) => ({ id: trace.createId('STEP'), title, dependsOn: [] }));
    for (const step of steps) registerStep(project, plan, step, trace);
    plan.steps.push(...steps);
  }
  const tasks = changeTasks({ ...plan, steps }, [], { action: 'generate' }, trace.createId);
  for (const [i, task] of tasks.entries()) {
    task.description = added[i].description;
    task.origin = { line: added[i].line, excerpt: added[i].excerpt ?? added[i].title };
    indexTask(project, task, trace, true);
  }
  (project.tasks ??= []).push(...tasks);
  return generationResult(project, doc, [plan], tasks.length);
}
