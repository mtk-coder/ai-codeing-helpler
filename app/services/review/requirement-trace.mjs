import { digest } from '../../core/patch.mjs';
import { textVersion } from '../../core/version.mjs';
import { contentOf, readLinks, saveLink } from '../design/requirement-links.mjs';
import { readUnits } from '../design/requirement-rows.mjs';
import { readSpecs, stateOf, unsettled } from '../design/requirements.mjs';
import { excerptOf, fromWhole, sourceRows, workOf } from '../tasks/materials.mjs';
import { evidenceStates, taskJudgeOf } from '../tasks/phase-gate.mjs';
import { complete, traceParts } from './traceability.mjs';

// 確定した要件ごとに、タスクから先の状態を示す。状態の決まりは持たず、対応表（traceParts）と
// 工程完了チェック（taskJudgeOf）の結果を、要件に結び付くタスクの分だけに絞る。
// 結び付けが確かでなければ、合格などと示さず「要再確認」にして、人に確かめてもらう。
export const traceColumns = {
  task: 'タスク',
  implementation: '実装',
  review: 'レビュー',
  test: 'テスト',
};
const unsure = '要再確認';
const unlinked = '未紐付け';
const done = new Set([...complete, '確認済み']);
const textShown = 300;
const unboundShown = 50;

const requirementReasons = {
  changed: '番号が同じ行の文が、確定した後に変わりました。',
  missing: '確定した文が、今の仕様書にありません。',
  renumbered: '文は同じですが、行の番号が変わりました。',
  unknown: '仕様書の本文を読めないため、確定した文と比べられません。',
};
const endedReasons = {
  excluded: '対象外にした行から作ったタスクです。',
  withdrawn: '取り下げた要件の行から作ったタスクです。',
};

function group(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}
const upper = (code) => (typeof code === 'string' && code ? code.toUpperCase() : null);

// 自動で作ったタスクが、どの要件の行から作られたかを調べる関数を作る。
// タスクの文は行頭の番号の外し方が要件と違い、1,200文字で切れている。文どうしは比べず、残した元の行を
// 今の仕様書の行と照合する。見つからなければ、元の行を要件と同じ方法で読み直して比べる。
// owners は結び付く要件で、reason があれば人の確認が要る。owners が空なら、reason は結べない理由。
function finder(spec) {
  const units = spec.units ?? [];
  const byKey = new Map(units.map((unit) => [unit.key, unit]));
  const byLine = new Map(units.flatMap((unit) => unit.lines.map((line) => [line, unit])));
  const skipped = new Map(spec.skipped.map(({ line, reason }) => [line, reason]));
  const raws = new Map();
  if (spec.units)
    for (const { line, raw } of sourceRows(spec.content, Infinity)) {
      const unit = byLine.get(line);
      if (unit || skipped.has(line)) group(raws, excerptOf(raw), { line, unit });
    }
  const confirmed = spec.rows.filter(({ status }) => status === 'confirmed');
  const owner = new Map();
  const texts = new Map();
  const codes = new Map();
  for (const row of confirmed) {
    const unit = spec.found.get(row)?.unit;
    if (unit) owner.set(unit, row);
    group(texts, row.digest, row);
    if (upper(row.code)) group(codes, upper(row.code), row);
  }
  const before = new Map();
  for (const row of confirmed)
    for (const entry of Array.isArray(row.history) ? row.history : [])
      if (typeof entry?.before?.digest === 'string') group(before, entry.before.digest, row);

  const first = (content) => readUnits(content).units[0];
  // 番号の列がある表の行は、1行だけ読むと番号が文に残る。見出しを補った読み方も試す。
  function readAgain(excerpt) {
    const table = excerpt.startsWith('|')
      ? '| No | - |\n|---|---|\n'
      : excerpt.includes('\t')
        ? 'No\t-\n'
        : null;
    return [first(excerpt), table && first(table + excerpt)].filter(Boolean);
  }
  const all = (rows, reason) => ({ owners: [...new Set(rows)].map((row) => ({ row, reason })) });

  return (task) => {
    const { line, excerpt } = task.origin;
    if (fromWhole(task.origin))
      return { owners: [], reason: '特定の行ではなく、残りの行をまとめたタスクです。' };
    const cut = excerpt.length > 1200;
    const hits = raws.get(excerpt) ?? [];
    const parsed = hits.length || cut ? [] : readAgain(excerpt);
    let found = new Set(
      hits.length
        ? hits.flatMap(({ unit }) => unit ?? [])
        : parsed.flatMap(({ key }) => byKey.get(key) ?? []),
    );
    let reason = null;
    if (found.size > 1) {
      // 同じ形の行が別の要件になっている。行番号で1つに絞れても、確かとは言えない。
      const near = hits.find((hit) => hit.unit && hit.line === line);
      if (near) found = new Set([near.unit]);
      reason = '元の行と同じ形の行が、仕様書に複数あります。';
    }
    if (found.size) {
      const [unit] = found;
      const values = new Set(unit.marks.map(({ value }) => value));
      // 1から始まる連番のずれは、要件の一覧と同じく確認を求めない。
      const renumbered =
        unit.marks.some(({ from }) => from !== 1) &&
        parsed.some(({ key, marks }) => key === unit.key && marks.some((m) => !values.has(m.value)));
      if (renumbered) reason ??= 'タスクを作った時と、行の番号が違います。';
      if (cut) reason ??= '元の行が長く、タスクに残した分だけでは全文が同じか確かめられません。';
      else if (!task.description?.includes(workOf(excerpt)))
        reason ??= 'タスクの作業内容が、元の行から書き換えられています。';
      const rows = [...found].flatMap((item) => owner.get(item) ?? []);
      if (rows.length) return all(rows, reason);
      const ended = spec.held.get(unit)?.status;
      return { owners: [], reason: endedReasons[ended] ?? 'まだ確定していない行から作ったタスクです。' };
    }
    if (hits.length)
      return {
        owners: [],
        reason:
          '要件の候補に含めない行（' + skipped.get(hits[0].line) + '）から作ったタスクです。',
      };
    // 元の文が今の仕様書にない。確定した時の文、引き継ぐ前の文、番号の順に手がかりを探す。
    const look = (map) => parsed.flatMap(({ key }) => map.get(key) ?? []);
    const now = cut
      ? confirmed.filter(({ text }) => text?.startsWith(first(excerpt.slice(0, -1))?.text ?? '\0'))
      : look(texts);
    if (now.length) return all(now, '元の行が、今の仕様書にありません。');
    const old = look(before);
    if (old.length) return all(old, 'この要件の、前の文から作ったタスクです。');
    const code = upper((cut ? first(excerpt) : parsed[0])?.code);
    const same = (code && codes.get(code)) || [];
    if (same.length === 1)
      return all(same, '番号は同じですが、タスクを作った時と行の文が違います。');
    return { owners: [], reason: '元の行が、今の仕様書にありません。' };
  };
}

const hasOrigin = ({ origin }) =>
  typeof origin?.excerpt === 'string' && Number.isInteger(origin.line);

// 仕様書1つ分の、要件とタスクの対応。
function bind(spec, { parts, entries, links }) {
  const shared = { '': [] };
  const byTask = new Map();
  const loose = new Set();
  const steps = new Map();
  for (const task of parts.tasks.values()) if (task.stepId) group(steps, task.stepId, task.id);
  const planIds = new Set(parts.plans.map(({ id }) => id));
  for (const entry of entries) {
    const { t } = entry;
    if (!Object.hasOwn(traceColumns, t.column)) continue;
    const id = t.targetId ?? t.id;
    if (id.startsWith('CHANGE-')) {
      const { taskId } = parts.records.get(id);
      if (parts.tasks.has(taskId)) group(byTask, taskId, entry);
      else loose.add(id);
    } else if (parts.tasks.has(id)) group(byTask, id, entry);
    else if (steps.has(id)) for (const taskId of steps.get(id)) group(byTask, taskId, entry);
    // 計画の確認はその計画のタスクを持つ要件、資料の確認は仕様書のすべての要件に関わる。
    else (shared[planIds.has(id) ? id : ''] ??= []).push(entry);
  }

  const find = finder(spec);
  const confirmed = spec.rows.filter(({ status }) => status === 'confirmed');
  const relations = new Map(confirmed.map((row) => [row, new Map()]));
  const reasons = new Map();
  for (const taskId of byTask.keys()) {
    const task = parts.tasks.get(taskId);
    const plan = parts.plans.find(({ id }) => id === task.planId);
    const automatic =
      plan?.material && plan.sourceIds?.[0] === spec.id && hasOrigin(task) && !task.specChange;
    const { owners, reason } = automatic
      ? find(task)
      : {
          owners: [],
          reason: task.specChange
            ? '仕様変更の影響から作った修正タスクです。'
            : '手で作ったタスクです。',
        };
    if (!owners.length) reasons.set(taskId, reason);
    for (const { row, reason: why } of owners)
      relations.get(row).set(taskId, { kind: why ? 'unsure' : 'automatic', reason: why });
  }
  const missing = new Map();
  for (const row of confirmed)
    for (const [taskId, link] of links.of(row.id)) {
      const mine = relations.get(row);
      const task = parts.tasks.get(taskId);
      if (link.status === 'cleared') continue;
      // 計画で絞り込んだ表では、ほかの計画のタスクを「削除された」と数えない。
      if (!task || !byTask.has(taskId)) {
        if (!parts.known.has(taskId)) group(missing, row, { taskId, link });
        continue;
      }
      const changed =
        link.digest !== row.digest
          ? '人が確かめた後に、要件の文が変わりました。'
          : link.content !== contentOf(task)
            ? '人が確かめた後に、タスクの内容が変わりました。'
            : null;
      const now = mine.get(taskId);
      if (!changed)
        mine.set(taskId, { kind: link.status === 'linked' ? 'manual' : 'excluded', link });
      else if (now) now.link = link;
      else if (link.status === 'linked') mine.set(taskId, { kind: 'unsure', reason: changed, link });
    }
  const used = new Set(
    [...relations.values()].flatMap((mine) =>
      [...mine].filter(([, { kind }]) => kind !== 'excluded').map(([taskId]) => taskId),
    ),
  );
  return {
    shared,
    byTask,
    loose,
    confirmed,
    relations,
    missing,
    unbound: [...byTask.keys()]
      .filter((taskId) => !used.has(taskId))
      .map((taskId) => ({
        taskId,
        reason: reasons.get(taskId) ?? '人が、関係がないと決めたタスクです。',
      })),
  };
}

const worst = (rows) =>
  rows.reduce((a, b) => (evidenceStates.indexOf(b[0]) < evidenceStates.indexOf(a[0]) ? b : a));
// 取り消せるのは、いま効いているか、古くなった人の結び付け。
const clearable = ({ kind, link }) => !!link && kind !== 'automatic';
const isSettled = ({ kind }) => kind === 'automatic' || kind === 'manual';

// 要件1件の行。根拠に使うのは確かな結び付けだけ。
function rowView({ spec, parts, bound, judge }, row) {
  const mine = bound.relations.get(row);
  const settled = [...mine].filter(([, relation]) => isSettled(relation)).map(([id]) => id);
  const waiting = [...mine.values()].filter(({ kind }) => kind === 'unsure').length;
  const state = stateOf(spec, row);
  const doubt = state !== 'same' || waiting > 0;
  const plans = new Set(settled.map((id) => parts.tasks.get(id).planId));
  const common = [
    ...bound.shared[''],
    ...[...plans].flatMap((id) => bound.shared[id] ?? []),
  ];
  const commonIds = new Set(common.map(({ t }) => t.id));
  const entries = [...new Set(settled.flatMap((id) => bound.byTask.get(id))), ...common];
  // 計画や資料の確認に残る問題は隠さない。合格しただけでは、この要件の確認を済ませたことにしない。
  const cells = parts.cellsOf(
    spec.id,
    entries,
    (item) => !commonIds.has(item.id) || item.state !== '合格',
  );
  const judged = settled.map((id) => judge(parts.tasks.get(id)));
  const [taskState, taskReason] = judged.length ? worst(judged) : [unlinked];
  const states = { task: taskState };
  for (const key of ['implementation', 'review', 'test']) {
    const found = cells[key].state;
    // タスクに結び付いていれば、確認や試験の記録がないだけなので「未実施」とする。
    states[key] = found === unlinked && settled.length ? '未実施' : found;
  }
  for (const key of Object.keys(states))
    if (doubt && (done.has(states[key]) || states[key] === unlinked)) states[key] = unsure;
  return {
    id: row.id,
    number: row.number,
    text:
      row.text !== null && row.text.length > textShown
        ? row.text.slice(0, textShown).toWellFormed() + '…'
        : row.text,
    lines: spec.found.get(row)?.unit.lines.slice(0, 3) ?? [],
    tasks: settled.length,
    waiting,
    state,
    doubt,
    cells: Object.fromEntries(
      Object.entries(states).map(([key, value]) => [
        key,
        {
          state: value,
          missing: !done.has(value),
          ...(key === 'task' && value === taskState && taskReason && { reason: taskReason }),
        },
      ]),
    ),
  };
}

// 全体の計算。計画を選ぶと、その計画のタスクだけで状態を決める。
function collect(project, planId) {
  const parts = traceParts(project, planId);
  parts.known = new Set((project.tasks ?? []).map((task) => task?.id));
  const links = readLinks(project);
  const all = readSpecs(project);
  const specs = new Map(all.map((spec) => [spec.id, spec]));
  const judge = taskJudgeOf(project);
  const rows = parts.specs.flatMap(({ id }) => {
    const spec = specs.get(id);
    if (!spec?.rows.some(({ status }) => status === 'confirmed')) return [];
    const bound = bind(spec, { parts, entries: parts.bySpec.get(id), links });
    return [{ spec, parts, bound, judge }];
  });
  const deleted = all
    .filter((spec) => spec.deleted)
    .flatMap((spec) => spec.rows.filter(({ status }) => status === 'confirmed')).length;
  return { rows, parts, links, deleted };
}
const taskView = (parts, taskId) => {
  const { title, planId } = parts.tasks.get(taskId);
  return {
    id: taskId,
    title,
    planId,
    plan: parts.plans.find(({ id }) => id === planId)?.title ?? '',
  };
};

// 要件を確定した仕様書だけを返す。未確定の案件では specs が空になり、画面は今までの表のまま。
export function requirementOverview(project, planId = '', found = collect(project, planId)) {
  return {
    planId,
    columns: traceColumns,
    unreadable: found.links.unreadable,
    deleted: found.deleted,
    specs: found.rows.map((item) => {
      const { spec, parts, bound } = item;
      const source = spec.units && textVersion(spec.content);
      return {
        id: spec.id,
        candidates: spec.free.length,
        review: unsettled(spec),
        // 確定か引き継ぎの後に、仕様書のどこかが変わった。
        changed: bound.confirmed.some(
          ({ history }) =>
            source && (Array.isArray(history) ? history : []).findLast((e) => e?.digest)?.spec !== source,
        ),
        withdrawn: spec.rows.filter(({ status }) => status === 'withdrawn').length,
        loose: bound.loose.size,
        unbound: bound.unbound.length,
        unboundTasks: bound.unbound
          .slice(0, unboundShown)
          .map(({ taskId, reason }) => ({ ...taskView(parts, taskId), reason })),
        rows: bound.confirmed.map((row) => rowView(item, row)),
      };
    }),
  };
}

// 画面に示した結び付けと違えば、保存しない。行の位置やタスクの進み具合の違いは含めない。
const revisionOf = ({ spec, parts }, row, taskId, relation, link) =>
  digest(
    JSON.stringify([
      row.id,
      row.digest,
      stateOf(spec, row),
      taskId,
      parts.tasks.has(taskId) ? contentOf(parts.tasks.get(taskId)) : null,
      relation?.kind ?? null,
      relation?.reason ?? null,
      link?.history.length ?? 0,
    ]),
  );
const signed = ({ action, at, name }) => ({ action, at, name });
const historyOf = (link) => (link?.history ?? []).map(signed).reverse();

function locate(found, requirementId) {
  for (const item of found.rows) {
    const row = item.bound.confirmed.find(({ id }) => id === requirementId);
    if (row) return { item, row };
  }
  throw new Error(
    'この要件は、確定した要件の一覧からなくなりました。対応表を読み込み直してください。',
  );
}

// 要件1件の詳細。タスクごとに、変更案・レビュー・テストの状態を示す。
export function requirementDetail(
  project,
  planId,
  requirementId,
  found = collect(project, planId),
) {
  const { item, row } = locate(found, requirementId);
  const { spec, parts, bound, judge } = item;
  const mine = bound.relations.get(row);
  const links = found.links.of(row.id);
  const names = new Map(parts.targets.map((t) => [t.id, t.title]));
  const states = (entries) => {
    const cells = parts.cellsOf(spec.id, entries);
    const pick = (key) =>
      cells[key].items
        .filter((one) => !one.task)
        .map(({ id, state, targetId }) => ({
          id,
          title: names.get(id),
          state,
          ...(targetId && targetId !== id && { targetId }),
        }));
    return { changes: pick('implementation'), reviews: pick('review'), tests: pick('test') };
  };
  const loneReasons = new Map(bound.unbound.map(({ taskId, reason }) => [taskId, reason]));
  const owners = new Map();
  for (const [{ number }, relations] of bound.relations)
    for (const [taskId, { kind }] of relations)
      if (kind !== 'excluded') group(owners, taskId, number);
  const plans = new Set([...mine.keys()].map((id) => parts.tasks.get(id).planId));
  const common = [...bound.shared[''], ...[...plans].flatMap((id) => bound.shared[id] ?? [])];
  return {
    ...rowView(item, row),
    specId: spec.id,
    text: row.text,
    reason: requirementReasons[stateOf(spec, row)] ?? null,
    linkedTasks: [...mine].map(([taskId, relation]) => {
      const [state, reason] = judge(parts.tasks.get(taskId));
      return {
        ...taskView(parts, taskId),
        kind: relation.kind,
        ...(relation.reason && { reason: relation.reason }),
        state,
        stateReason: reason,
        ...states(bound.byTask.get(taskId)),
        revision: revisionOf(item, row, taskId, relation, links.get(taskId)),
        clearable: clearable(relation),
        history: historyOf(links.get(taskId)),
      };
    }),
    missingTasks: (bound.missing.get(row) ?? []).map(({ taskId, link }) => ({
      id: taskId,
      revision: revisionOf(item, row, taskId, undefined, link),
      history: historyOf(link),
    })),
    shared: states(common).reviews,
    choices: [...bound.byTask.keys()]
      .filter((taskId) => !mine.has(taskId))
      .map((taskId) => ({
        ...taskView(parts, taskId),
        // 1つのタスクを複数の要件に結び付けられる。今の結び付き先を示す。
        numbers: owners.get(taskId) ?? [],
        reason: loneReasons.get(taskId) ?? null,
        revision: revisionOf(item, row, taskId, undefined, links.get(taskId)),
        history: historyOf(links.get(taskId)),
      })),
  };
}

const stale = () =>
  new Error(
    '表示した後に、要件かタスクの結び付けが変わりました。読み込み直して、内容を確かめてください。',
  );

// 結び付け、関係がないという判断、取り消し。人が画面で1件ずつ行う。
export function editRequirementLink(db, project, planId, input) {
  const { requirementId, taskId, action, revision } = input;
  const found = collect(project, planId);
  const { item, row } = locate(found, requirementId);
  const { parts, bound, spec } = item;
  const relation = bound.relations.get(row).get(taskId);
  const link = found.links.of(row.id).get(taskId);
  if (revision !== revisionOf(item, row, taskId, relation, link)) throw stale();
  const save = (status) =>
    saveLink(db, project, {
      requirement: row,
      targetId: taskId,
      task: parts.tasks.get(taskId),
      status,
    });
  if (action === 'clear') {
    const gone = bound.missing.get(row)?.some((one) => one.taskId === taskId);
    if (!gone && !(relation && clearable(relation))) throw stale();
    return save('cleared');
  }
  if (!['link', 'exclude'].includes(action)) throw new Error('不明な操作です。');
  if (!bound.byTask.has(taskId) || (relation && relation.kind !== 'unsure')) throw stale();
  if (action === 'exclude' && !relation) throw stale();
  // 文が定まっていない要件に結び付けても、確定し直した時点でまた確認が要る。
  if (stateOf(spec, row) !== 'same')
    throw new Error('先に「要件の一覧」で、この要件の今の文を確かめてください。');
  return save(action === 'link' ? 'linked' : 'excluded');
}
