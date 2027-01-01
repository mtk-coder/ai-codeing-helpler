import { digest } from '../../core/patch.mjs';
import { selection } from '../ai-rules/instructions.mjs';
import { overview } from '../inspection/checklists.mjs';
import { active, comparisons, keyOf, recorded, requireValid, textDigest, write } from './conflicts.mjs';
import { lineAt, plain } from './conflict-text.mjs';

// 照合の条件。同じ条件で再照合するときと、前回と比べられるかの判断に使う。
export function conditions(project, row) {
  const record = project.aiRules?.instructions.find((i) => i.id === row.instructionId);
  const whole = row.targetScope === 'all';
  return {
    ruleIds: row.snapshot.ruleIds,
    templateId: record?.templateId ?? null,
    whole,
    targetPaths: whole ? [] : row.targetPaths,
    allowNewFiles: Boolean(row.allowNewFiles),
    sourceIds: row.materials?.sourceIds ?? [],
    attachedPaths: row.materials?.paths ?? [],
  };
}
const conditionNames = {
  ruleIds: '規約',
  templateId: '雛形',
  whole: '対象ファイルの範囲',
  targetPaths: '対象ファイル',
  allowNewFiles: '新しいファイルの許可',
  sourceIds: '添付した資料',
  attachedPaths: '添付したファイル',
};
const same = (a, b) =>
  JSON.stringify(Array.isArray(a) ? a.toSorted() : a) ===
  JSON.stringify(Array.isArray(b) ? b.toSorted() : b);

// 直した後の照合で、前回の矛盾が消えたかを示す。確かめられないときは、消えたと言わず理由を返す。
export function outcome(project, row) {
  const rows = comparisons(project, row.taskId);
  const previous = rows
    .slice(0, rows.indexOf(row))
    .findLast((r) => active(project.conflictFixes?.[r.resultId]).length);
  if (!previous) return null;
  const fix = project.conflictFixes[previous.resultId];
  const keysOf = (r, f) =>
    f.evidenceIds.map((ref) => keyOf(r.snapshot.evidence[Number(ref.slice(1)) - 1]));
  const pathsOf = (r, index) =>
    (r.places?.[index] ?? []).map((p) => p.from).filter((p) => p && p !== 'request');
  const now = row.comparison.findings.map((f, i) => ({
    part: f.part.trim(),
    from: [...keysOf(row, f), ...pathsOf(row, i)],
  }));
  const old = conditions(project, previous);
  const current = conditions(project, row);
  const changed = Object.keys(conditionNames)
    .filter((name) => !same(old[name], current[name]))
    .map((name) => conditionNames[name]);
  const text = (value) => plain(value ?? '').trim();
  if (text(fix.request ?? previous.request) !== text(row.request)) changed.unshift('依頼文');
  const known = new Set(row.snapshot.evidence.map(keyOf));
  return {
    comparisonId: previous.resultId,
    rows: previous.comparison.findings.map((f, i) => {
      const keys = keysOf(previous, f);
      const mine = [...keys, ...pathsOf(previous, i)];
      const fixes = active(fix).filter((a) => a.conflicts.includes('F' + (i + 1)));
      const base = {
        part: f.part,
        applied: fixes.length > 0,
        ...(fixes.some((a) => a.code) ? { code: true } : {}),
      };
      if (now.some((n) => n.part === f.part.trim() || n.from.some((key) => mine.includes(key))))
        return { ...base, state: 'remains' };
      const reason =
        row.comparison.status !== 'clear'
          ? '今回の照合に、ほかの指摘が残っています。'
          : changed.length
            ? '前回と照合の条件が違います（' + changed.join('、') + '）。'
            : keys.some((key) => !known.has(key))
              ? '前回の根拠の一部が、今回の照合に含まれていません。'
              : fixes.length
                ? ''
                : '修正を反映していません。';
      return reason ? { ...base, state: 'unknown', reason } : { ...base, state: 'gone' };
    }),
  };
}

// タスクの反映の記録。再照合で新しい結果になっても、変更前の文を後から見られるようにする。
export const history = (project, taskId) =>
  Object.values(project.conflictFixes ?? {})
    .filter((fix) => fix.taskId === taskId)
    .flatMap((fix) => fix.applied)
    .toSorted((a, b) => b.at.localeCompare(a.at) || (b.order ?? 0) - (a.order ?? 0));
export const publicRecord = (record) => {
  const { id, at, origin, label, title, line, before, after, reason, created, undoneAt } = record;
  return { id, at, origin, label, title, line, before, after, reason, created, undoneAt };
};

// 反映で影響を受けるタスク。資料を使うタスクと、最後の照合がその資料を根拠にするか添付したタスクを挙げる。
function affected(project, taskId, sources) {
  const has = (kind, id) => sources.some((s) => s.kind === kind && s.sourceId === id);
  const tables = new Set(
    sources.some((s) => s.kind === 'viewpoint')
      ? overview(project)
          .taskChecklists.filter((c) => has('viewpoint', c.checklistId))
          .map((c) => c.taskId)
      : [],
  );
  const designs = (project.documents ?? []).filter((d) => has('design', d.id));
  return (project.tasks ?? []).flatMap((task) => {
    const specs = task.specIds ?? [];
    const last = comparisons(project, task.id).at(-1);
    const cited = last?.snapshot.evidence ?? [];
    const attached = last?.materials?.sourceIds ?? [];
    const uses =
      specs.some((id) => has('spec', id)) ||
      designs.some((d) => (d.specIds ?? d.sourceIds ?? []).some((id) => specs.includes(id))) ||
      (selection(project, task.id).ruleIds ?? []).some((id) => has('rule', id)) ||
      tables.has(task.id) ||
      attached.some((id) => has('spec', id) || has('design', id)) ||
      cited.some((e) => has(e.kind, e.sourceId));
    return uses
      ? [{ id: task.id, title: task.title, ...(task.id === taskId ? { current: true } : {}) }]
      : [];
  });
}

// 控えに反映してみて、増えるタスクと影響するタスクを数える。案件には何も保存しない。
export function effects(project, taskId, sources, run) {
  const copy = structuredClone(project);
  run(copy);
  const known = new Set((project.tasks ?? []).map((t) => t.id));
  const created = (copy.tasks ?? []).filter((t) => !known.has(t.id)).map((t) => t.title);
  const tasks = affected(
    project,
    taskId,
    sources.filter((s) => s.kind !== 'request'),
  );
  return { created, tasks, digest: digest(JSON.stringify([created, tasks])) };
}
export const requireSeen = (found, seen) =>
  requireValid(
    found.digest === seen,
    '影響するタスクが、確かめた時から変わりました。何も変更していません。影響するタスクを見直してください。',
  );

function find(project, taskId, recordId) {
  const record = history(project, taskId).find((r) => r.id === recordId);
  requireValid(record, '反映の記録が見つかりません。画面を更新してください。');
  requireValid(!record.undoneAt, 'この修正は、すでに元に戻しています。');
  return record;
}
// 同じ対象へ、この修正より後に反映し、まだ元に戻していない修正。新しい順に返す。
function following(project, record) {
  const fixes = Object.values(project.conflictFixes);
  const { taskId } = fixes.find((fix) => fix.applied.includes(record));
  // 依頼文はタスクごとに違う。資料は、ほかのタスクからの反映も同じ本文を変える。
  return fixes
    .filter((fix) => record.target !== 'request' || fix.taskId === taskId)
    .flatMap((fix) => fix.applied)
    .filter((r) => r.target === record.target && !r.undoneAt && (r.order ?? 0) > record.order)
    .toSorted((a, b) => b.order - a.order);
}
// 自動で戻すのは、今の文が反映の直後の文と完全に同じときだけ。位置を推測して一部だけを戻さない。
function restore(project, row, record) {
  const found = recorded(project, row, record);
  if (!found) return { reason: '対象が削除されているか、見つかりません。' };
  const { exact } = record;
  if (!exact) return { reason: '反映した直後の文を確かめる記録がないため、自動では戻しません。' };
  const version = textDigest(found);
  const newer = following(project, record);
  // 直した文が一巡して同じ文に戻っていても、先に戻せる後の修正を残したまま、先の修正を戻さない。
  const sooner = newer.some((r) => r.exact?.to === version);
  if (version !== exact.to || sooner) {
    // 後の修正を新しい順に戻せば、この修正の直後の文になるか。
    const last = newer.reduce((state, r) => (r.exact?.to === state ? r.exact.from : null), version);
    const rest = newer.length ? '同じ対象へ後から反映した修正が' + newer.length + '件残っています。' : '';
    return {
      reason:
        last === exact.to || (sooner && version === exact.to)
          ? rest +
            '「反映した修正」で、新しい順に先に元に戻してください。別のタスクで反映した修正は、そのタスクの画面で戻せます。'
          : 'この修正の後に、別の変更が入っています。' +
            rest +
            '今の文が反映した直後の文と同じではないため、自動では戻しません。',
    };
  }
  const { start, length, before = record.before } = exact;
  const raw = found.raw.slice(0, start) + before + found.raw.slice(start + length);
  if (digest(raw) !== exact.from)
    return {
      reason: '保存の形が変わるため、反映する前の文と完全に同じ文には戻せません。自動では戻しません。',
    };
  return { found, version, raw, start: plain(found.raw.slice(0, start)).length };
}
function revert(project, row, record, save) {
  const { found, raw, start } = restore(project, row, record);
  const edits = [{ start, before: record.after, after: record.before }];
  write(project, row, found, { raw, changes: edits, edits }, save);
  record.undoneAt = new Date().toISOString();
}

// 元に戻す前に、差分と影響するタスクを示す。戻せないときは理由を示す。
export function undoPlan(project, row, taskId, recordId, save) {
  const record = find(project, taskId, recordId);
  const { found, version, start, reason } = restore(project, row, record);
  const base = { ...publicRecord(record), kind: record.kind };
  if (reason) return { ...base, possible: false, reason };
  const kept = new Set((project.tasks ?? []).map((t) => t.id));
  return {
    ...base,
    possible: true,
    version,
    title: found.title,
    line: lineAt(found.content, start) + (record.before ? 0 : 1),
    remaining: (record.created ?? []).filter((t) => kept.has(t.id)).map((t) => t.title),
    impact: effects(project, taskId, [record], (copy) => {
      const again = comparisons(copy, taskId).at(-1);
      revert(copy, again, find(copy, taskId, recordId), save(copy));
    }),
  };
}
export function undo(project, row, { taskId, recordId, version, impact, approved }, save) {
  requireValid(approved === true, '明示的な承認が必要です。');
  const plan = undoPlan(project, row, taskId, recordId, save);
  requireValid(plan.possible, plan.reason);
  requireValid(
    plan.version === version,
    '差分を示した後に、対象の内容が変わりました。何も変更していません。差分を見直してください。',
  );
  requireSeen(plan.impact, impact);
  revert(project, row, find(project, taskId, recordId), save(project));
}
