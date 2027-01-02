import { digest, withoutApprovalMarks } from '../../core/patch.mjs';
import { judgedOrder, outcome } from '../projects/signoffs.mjs';
import { materialChange, noteMaterials } from './materials.mjs';

const purposes = ['implementation', 'review', 'security', 'test'];
const knowledgeRelation = 'contributesToChecklist';

// 同じナレッジから複数の項目が追加されても、表へのリンクは1本だけ共有する。
function pruneKnowledgeLinks(project, tableId, items) {
  const sources = new Set(items.map((item) => item.sourceKnowledgeId));
  project.links = project.links.filter(
    (link) =>
      link.toId !== tableId || link.relation !== knowledgeRelation || sources.has(link.fromId),
  );
}

function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + 'を入力してください。');
  return value.trim();
}
function find(rows, id, label) {
  const row = rows.find((x) => x.id === id);
  if (!row) throw new Error(label + 'が見つかりません。');
  return row;
}
function fingerprint(project, record) {
  return savedFingerprint(
    project,
    record.id.startsWith('CHANGE-') ? withoutApprovalMarks(record) : record,
  );
}

// 以前の版は、承認の操作が書いた欄も照合値に含めて保存していた。
function savedFingerprint(project, record) {
  // 共通レコードには設計資料の本文が含まれないため、保存された資料全体も照合する。
  const doc = project.documents?.find((entry) => entry.id === record.id);
  return digest(JSON.stringify(doc ? [record, doc] : record));
}

function targets(project) {
  const internal = new Set(
    [...(project.checklists ?? []), ...(project.inspections ?? [])].map((x) => x.id),
  );
  for (const id of project.retiredChecklistIds ?? []) internal.add(id);
  return project.records.filter((x) => !internal.has(x.id) && x.status !== 'superseded');
}

// 部分承認で行番号がずれ、同じファイルの index 行が消える。本文と出力位置は変わらない。
function hunkHashes({ patch, blocks }) {
  const wholeFiles = new Set(
    blocks.filter((block) => block.range === 'ファイル全体').map((block) => block.file),
  );
  const hunks = patch.split(/(?=^diff --git )/m).flatMap((file) => {
    if (wholeFiles.has(file.split('\n', 1)[0])) return [digest(file)];
    const [header, ...parts] = file.split(/(?=^@@ -)/m);
    const prefix = header.replace(/^index .*\n/m, '');
    return parts.length
      ? parts.map((part) => digest(prefix + part.replace(/^@@ -\d+/, '@@ -')))
      : [digest(file)];
  });
  if (hunks.length !== blocks.length) return [];
  return hunks.map((hash, i) => digest(JSON.stringify([hash, annotation(blocks[i])])));
}

function annotation(block) {
  return [block.file, block.range?.replace(/^@@ -\d+/, '@@ -'), block.itemId, block.reason];
}

// 工程の判定に残す変更案の照合値。needsReview に渡すと、承認だけが進んだ場合は同じ内容とみなす。
export const changeBasis = (project, target) => ({
  targetHash: fingerprint(project, target),
  reviewBasis: reviewBasis(project, target),
});

// 承認前後のブロックの説明、観点、ファイル別の増減を合算して照合する。
function reviewConditions(project, target, count) {
  const {
    status,
    approvals,
    base,
    patch,
    blocks,
    files,
    digest: patchDigest,
    ...conditions
  } = target;
  const added = approvals.slice(count);
  const pending = status === 'proposed' ? [{ blocks, files }] : [];
  const annotations = [],
    totals = new Map();
  for (const part of [...added, ...pending]) {
    for (const block of part.blocks) annotations.push(JSON.stringify(annotation(block)));
    for (const file of part.files) {
      const sum = totals.get(file.path) ?? [0, 0];
      sum[0] += file.added;
      sum[1] += file.removed;
      totals.set(file.path, sum);
    }
  }
  if (digest(patch) !== patchDigest) return null;
  return fingerprint(project, {
    ...conditions,
    approvals: approvals.slice(0, count),
    ref: base?.ref,
    digest: added[0]?.digest ?? patchDigest,
    annotations: annotations.sort(),
    totals: [...totals].sort(),
  });
}

// 実装チャットの変更案では、影響、処理の流れ、根拠、試験の案もブロックごとに確認する。
function chatNotes(target, count) {
  const blocks = target.approvals.slice(count).flatMap((part) => part.blocks);
  if (target.status === 'proposed') blocks.push(...target.blocks);
  return digest(JSON.stringify(blocks.map((b) => JSON.stringify(b.chat ?? null)).sort()));
}

function reviewBasis(project, target) {
  if (
    !target.id.startsWith('CHANGE-') ||
    target.status !== 'proposed' ||
    !Array.isArray(target.approvals) ||
    !Array.isArray(target.blocks) ||
    !Array.isArray(target.files) ||
    typeof target.patch !== 'string'
  )
    return;
  const count = target.approvals.length;
  const conditions = reviewConditions(project, target, count);
  if (conditions)
    return { count, conditions, hunks: hunkHashes(target), notes: chatNotes(target, count) };
}

// 承認だけが進んだ場合は、どの用途でも、確認した内容が同じなら人の確認を維持する。
function approvalOnly(project, target, run) {
  if (
    !target.id.startsWith('CHANGE-') ||
    !['proposed', 'applied'].includes(target.status) ||
    !Array.isArray(target.approvals) ||
    !target.approvals.length ||
    !Array.isArray(target.blocks) ||
    !Array.isArray(target.files) ||
    typeof target.patch !== 'string'
  )
    return false;
  const last = target.approvals.at(-1);
  if (last?.changeId !== target.id) return false;
  if (
    target.status === 'applied' &&
    (last.digest !== target.digest ||
      JSON.stringify(last.blocks) !== JSON.stringify(target.blocks) ||
      JSON.stringify(last.files) !== JSON.stringify(target.files))
  )
    return false;
  const basis = run.reviewBasis;
  if (!basis || (target.status === 'applied' && target.approvals.length === basis.count + 1)) {
    // 一括承認は旧形式でも直前のレコードを復元できる。部分承認前の旧記録は推測しない。
    return (
      target.status === 'applied' &&
      fingerprint(project, {
        ...target,
        status: 'proposed',
        approvals: target.approvals.slice(0, -1),
      }) === run.targetHash
    );
  }
  const added = target.approvals.slice(basis.count);
  if (
    !added.length ||
    added.some(
      (a) =>
        a?.changeId !== target.id ||
        a.stepId !== target.stepId ||
        a.checklistId !== target.checklistId ||
        !Array.isArray(a.blocks) ||
        !a.blocks.length ||
        !Array.isArray(a.files) ||
        !a.files.length,
    )
  )
    return false;
  const hunks = new Set(basis.hunks);
  const current = hunkHashes(target);
  return (
    current.length > 0 &&
    current.every((hash) => hunks.delete(hash)) &&
    // この控えがない以前の記録は、今までの照合だけで判断する。
    (!basis.notes || basis.notes === chatNotes(target, basis.count)) &&
    reviewConditions(project, target, basis.count) === basis.conditions
  );
}

// 確認した後に対象そのものが変わったか。関係する設計資料の変更は materialChange で見分ける。
export function targetChanged(project, run) {
  const target = project.records.find((x) => x.id === run.targetId);
  return (
    !target ||
    target.status === 'superseded' ||
    (![fingerprint, savedFingerprint].some((hash) => hash(project, target) === run.targetHash) &&
      !approvalOnly(project, target, run))
  );
}

export const needsReview = (project, run) =>
  targetChanged(project, run) || !!materialChange(project, run);

// 以前の照合値は、承認の操作が欄を書き換えると復元できない。照合用の情報がない記録も、部分承認の後は
// 照合できない。今の変更案と一致する間に今の計算へ直す。すでに一致しない記録は古いまま残す。
export function renewInspections(project, target) {
  const saved = savedFingerprint(project, target);
  const targetHash = fingerprint(project, target);
  for (const run of project.inspections ?? []) {
    if (run.targetId !== target.id || ![saved, targetHash].includes(run.targetHash)) continue;
    if (run.targetHash === targetHash && run.reviewBasis) continue;
    run.targetHash = targetHash;
    const basis = reviewBasis(project, target);
    if (basis) run.reviewBasis = basis;
  }
}

// 確認を始めた後に観点表の項目が変わったか、表が削除されたかを返す。名前と並び順は問わない。
export function tableChange(project, run) {
  const table = (project.checklists ?? []).find(
    (t) => t.id === run.checklistId && t.purpose === run.purpose && available(project, t),
  );
  if (!table) return 'deleted';
  const items = run.items ?? [];
  const same =
    table.items?.length === items.length &&
    items.every((i) => table.items.some((t) => t.id === i.id && t.text === i.text));
  return same ? null : 'changed';
}

// 削除した観点表では再確認できない。以後に別の表で全項目が適合すれば、その記録を外して行き止まりを防ぐ。
// rows は同じ対象の記録を古い順に並べたもの。表を変更しただけの記録は、同じ表で確認できるため残す。
export function retiredRuns(project, rows) {
  const retired = new Set();
  const tables = new Set();
  let passed = false;
  for (const run of rows.toReversed()) {
    const change = tableChange(project, run);
    if (passed && change === 'deleted') retired.add(run);
    // 適合は、表ごとの最新の記録だけで判断する。
    if (!tables.has(run.checklistId))
      passed ||=
        !change &&
        !!run.items?.length &&
        run.items.every((item) => item.status === 'pass') &&
        !needsReview(project, run);
    tables.add(run.checklistId);
  }
  return retired;
}

// 適合と判定した時点で付いていた、同じ対象・観点表のほかの記録の不適合を resolved に控える。
// 不適合と判定した時点で付いていた適合は、日時のない以前の適合とも前後を比べられるよう against に控える。
// 以前の記録も後から判定し直せるため、確認を始めた順だけでは、どちらの判定が新しいか分からない。
function noteOutcome(project, run, item) {
  const others = project.inspections.filter(
    (row) =>
      row !== run &&
      row.targetId === run.targetId &&
      row.checklistId === run.checklistId &&
      row.purpose === run.purpose,
  );
  // 同じ内容の不適合を付け直した場合も、解消していない判定に戻す。
  for (const row of [...others, run])
    for (const notes of [row.resolved, row.against]) {
      if (row === run) delete notes?.[item.id];
      else delete notes?.[item.id]?.[run.id];
    }
  const [field, opposite] = item.status === 'pass' ? ['resolved', 'fail'] : ['against', 'pass'];
  const found = others.flatMap((row) => {
    const old = row.items.find((entry) => entry.id === item.id);
    return old?.status === opposite ? [[row.id, outcome(old)]] : [];
  });
  if (found.length) (run[field] ??= {})[item.id] = Object.fromEntries(found);
}

// 記録 run の適合と、同じ対象・観点表の記録 other の不適合のどちらが後かを調べる関数を作る。
// 判定の日時を優先し、なければ判定した時の控えを使う。どちらでも分からなければ、どちらともしない。
export function judgements(project) {
  const order = judgedOrder(project);
  function passedLater(run, other, item) {
    const pass = run.items.find((entry) => entry.id === item.id);
    if (pass?.status !== 'pass') return;
    const difference = order([run, pass], [other, item]);
    if (difference !== undefined) return difference > 0;
    if (run.resolved?.[item.id]?.[other.id] === outcome(item)) return true;
    if (other.against?.[item.id]?.[run.id] === outcome(pass)) return false;
  }
  const failures = (run) => run.items.filter((item) => item.status === 'fail');
  return {
    // 不適合が、すべて適合より前に付いたと分かるか。
    resolves: (run, other) =>
      failures(other).every((item) => passedLater(run, other, item) === true),
    // 適合より後に付いたと分かる不適合があるか。
    overrules: (other, run) =>
      failures(other).some((item) => passedLater(run, other, item) === false),
  };
}

// 最新の記録が適合でも、その後に以前の記録へ付けた不適合が残る対象について、その記録の ID を返す。
// 工程完了チェックと同じ条件で、確認履歴の見出しに数える。
export function lateFailures(project) {
  const { overrules } = judgements(project);
  const groups = Map.groupBy(project.inspections ?? [], (run) =>
    JSON.stringify([run.purpose, run.targetId, run.checklistId]),
  );
  return [...groups.values()].flatMap((runs) => {
    const last = runs.at(-1);
    const passed = last.items?.length && last.items.every((item) => item.status === 'pass');
    if (runs.length < 2 || !passed) return [];
    const changed = (run) => targetChanged(project, run) || !!tableChange(project, run);
    if (changed(last) || materialChange(project, last)) return [];
    const late = runs.findLast(
      (run) =>
        run.items?.some((item) => item.status === 'fail') && overrules(run, last) && !changed(run),
    );
    return late ? [late.id] : [];
  });
}

function stepFor(project, task) {
  if (!task.stepId) return;
  const plan = project.plans?.find((row) => row.id === task.planId);
  return plan?.steps.find((step) => step.id === task.stepId);
}

function available(project, table) {
  return (
    !table.deleted &&
    !table.deletedAt &&
    !project.retiredChecklistIds?.includes(table.id) &&
    (!table.projectId || table.projectId === project.id)
  );
}

function resolveChecklist(project, task, step, purpose, tables) {
  const taskId = task.id;
  const settingsUrl = '/inspection?' + new URLSearchParams({ taskId, purpose });
  const candidates = tables.filter((t) => t.purpose === purpose);
  function result(table, source, reason) {
    return {
      taskId,
      purpose,
      checklistId: table?.id ?? null,
      title: table?.title ?? null,
      source: table ? source : 'missing',
      reason,
      settingsUrl,
    };
  }
  for (const [owner, label, source] of [
    [task, 'タスクの手動指定', 'manual'],
    [step, '工程「' + step?.title + '」の既定', 'auto'],
    [project.defaults, '案件の既定', 'auto'],
  ]) {
    const id = owner?.checklistIds?.[purpose];
    if (id === undefined) continue;
    const table = candidates.find((t) => t.id === id);
    if (id === null) return result(null, source, label + 'は「なし」です。');
    return result(
      table,
      source,
      table
        ? label + 'を使用します。'
        : label + 'の表が削除されたか、この案件・用途では利用できません。',
    );
  }
  if (candidates.length === 1)
    return result(candidates[0], 'auto', 'この案件で用途が一致する表が1件です。');
  return result(
    null,
    'missing',
    candidates.length
      ? '同じ用途の表が複数あります。使用する表を選択してください。'
      : 'この用途の表を作成して保存してください。',
  );
}

function assign(project, { taskId, purpose, checklistId, stepId }) {
  if (!purposes.includes(purpose)) throw new Error('用途が正しくありません。');
  const task = find(project.tasks ?? [], taskId, 'タスク');
  const step = stepFor(project, task);
  const owner = stepId === undefined ? task : step;
  if (!owner || (stepId !== undefined && stepId !== step.id))
    throw new Error('工程が一致しません。');
  const tables = project.checklists.filter((t) => available(project, t));
  if (checklistId === null) {
    if (owner.checklistIds) delete owner.checklistIds[purpose];
  } else {
    if (!tables.some((t) => t.id === checklistId && t.purpose === purpose))
      throw new Error('同じ案件・用途の観点表を指定してください。');
    (owner.checklistIds ??= {})[purpose] = checklistId;
  }
  return resolveChecklist(project, task, step, purpose, tables);
}

export function overview(project) {
  const tables = (project.checklists ?? []).filter((t) => available(project, t));
  const taskSettings = (project.tasks ?? []).map((task) => {
    const step = stepFor(project, task);
    return {
      taskId: task.id,
      title: task.title,
      planId: task.planId,
      stepId: step?.id,
      stepTitle: step?.title,
      stepDefaults: step?.checklistIds,
      manual: task.checklistIds,
    };
  });
  return {
    projectId: project.id,
    name: project.name,
    targets: targets(project).map((x) => ({
      id: x.id,
      title: x.title,
      hash: fingerprint(project, x),
    })),
    checklists: tables,
    taskSettings,
    taskChecklists: (project.tasks ?? []).flatMap((task) => {
      const step = stepFor(project, task);
      return purposes.map((purpose) => resolveChecklist(project, task, step, purpose, tables));
    }),
    inspections: (project.inspections ?? []).map((run) => {
      const targetChange = targetChanged(project, run);
      const materials = materialChange(project, run);
      const change = tableChange(project, run);
      return {
        ...run,
        needsReview: targetChange || !!materials || !!change,
        targetChange,
        materialChange: materials,
        tableChange: change,
      };
    }),
    lateFailures: lateFailures(project),
  };
}

// 次回すべての行を同時に変更するときの標準ID欄と changes のキー差を含める。
function checkGrowth(projectId, { title, purpose }, items) {
  const create = { action: 'create', projectId, title, purpose, items };
  const bytes = Buffer.byteLength(JSON.stringify(create)) + 65 + 49 * items.length;
  if (bytes > 32 * 1024 * 1024)
    throw new Error(
      '全項目の再編集に32 MiBを超えるため保存できません。項目を複数の表に分けて保存してください。',
    );
}

function applyChanges(table, changes, originals) {
  if (!Array.isArray(changes)) throw new Error('項目の差分が不正です。');
  const edits = new Map();
  const additions = [];
  for (const change of changes) {
    if (change?.id === undefined && !change?.remove) {
      additions.push(change);
      continue;
    }
    if (!originals.has(change?.id)) throw new Error('項目が見つかりません。');
    if (edits.has(change.id)) throw new Error('項目IDが重複しています。');
    edits.set(change.id, change);
  }
  return table.items
    .map((item) => edits.get(item.id) ?? item)
    .filter((item) => item.remove !== true)
    .concat(additions);
}

function edit(project, input, { createId, upsertRecord }, previous) {
  const title = required(input.title, '表名');
  if (!purposes.includes(input.purpose) || (previous && previous.purpose !== input.purpose))
    throw new Error('用途が正しくありません。');
  const originals = new Map();
  for (const item of previous?.items ?? []) originals.set(item.id, item);
  let rows = input.items;
  if (previous && input.changes !== undefined) {
    if (rows !== undefined) throw new Error('項目と差分は同時に指定できません。');
    rows = applyChanges(previous, input.changes, originals);
  }
  if (!Array.isArray(rows) || !rows.length) throw new Error('項目が必要です。');
  if (rows.length > (previous?.items.length ?? 0))
    checkGrowth(
      project.id,
      { title, purpose: input.purpose },
      rows.map((row) => ({ text: required(row?.text, '観点') })),
    );
  const seen = new Set();
  const items = rows.map((item) => {
    const text = required(item?.text, '観点');
    const original = item.id === undefined ? { id: createId('ITEM') } : originals.get(item.id);
    if (!original) throw new Error('項目が見つかりません。');
    const id = original.id;
    if (seen.has(id)) throw new Error('項目IDが重複しています。');
    seen.add(id);
    return { ...original, text };
  });
  const table = previous ?? { id: createId('CHECKLIST') };
  Object.assign(table, { title, purpose: input.purpose, items });
  if (previous) pruneKnowledgeLinks(project, table.id, items);
  if (!previous) project.checklists.push(table);
  upsertRecord(project, { id: table.id, title, specIds: [] });
  return table;
}

export function applyInspection(project, input, trace) {
  const { createId, upsertRecord, linkRecords } = trace;
  project.checklists ??= [];
  project.inspections ??= [];
  if (input.action === 'assign') return assign(project, input);
  if (input.action === 'create') return edit(project, input, trace);
  if (input.action === 'record') {
    const run = find(project.inspections, input.inspectionId, '確認記録');
    if (targetChanged(project, run))
      throw new Error('対象が変更または削除されました。再選択してください。');
    if (materialChange(project, run))
      throw new Error(
        '確認を始めた後に、関係する設計資料が変更されました。資料を見直し、確認を始め直してください。',
      );
    if (tableChange(project, run))
      throw new Error('観点表が変更または削除されました。再選択してください。');
    const item = find(run.items, input.itemId, '確認項目');
    if (!['pass', 'fail'].includes(input.status))
      throw new Error('適合または不適合を選択してください。');
    const location = required(input.location, '該当箇所');
    const reason = required(input.reason, '確認理由');
    Object.assign(item, { status: input.status, location, reason });
    noteOutcome(project, run, item);
    return run;
  }
  const table = find(project.checklists, input.checklistId, '観点表');
  if (input.action === 'addItem') {
    const text = required(input.text, '観点');
    const sourceKnowledgeId = required(input.sourceKnowledgeId, '出典ID');
    const isKnowledge = (id) =>
      typeof id === 'string' &&
      id.trim() &&
      project.records.some((r) => r.id === id && r.type === 'knowledge');
    if (!isKnowledge(sourceKnowledgeId))
      throw new Error('このプロジェクトのナレッジを指定してください。');
    const existing = table.items.find((x) => x.text.trim() === text);
    if (!existing)
      checkGrowth(project.id, table, [...table.items.map(({ text }) => ({ text })), { text }]);
    // 旧形式の項目は出典IDだけを保持している。再追加時の出典で置き換えない。
    const item = existing ?? { id: createId('ITEM'), text, sourceKnowledgeId };
    const fromId = item.sourceKnowledgeId;
    const linked = project.links.some(
      (link) =>
        link.fromId === fromId && link.toId === table.id && link.relation === knowledgeRelation,
    );
    if (!linked && isKnowledge(fromId)) {
      linkRecords(project, { fromId, toId: table.id, relation: knowledgeRelation });
    }
    if (!existing) table.items.push(item);
    return { item, created: !existing };
  }
  if (input.action === 'update') return edit(project, input, trace, table);
  if (input.action === 'delete') {
    // 確認履歴のリンクを残し、現行の項目を示す出典リンクだけを外す。
    pruneKnowledgeLinks(project, table.id, []);
    project.checklists.splice(project.checklists.indexOf(table), 1);
    (project.retiredChecklistIds ??= []).push(table.id);
    return { id: table.id };
  }
  if (input.action !== 'select') throw new Error('操作が正しくありません。');
  if (table.purpose !== input.purpose) throw new Error('用途が一致しません。');
  const target = find(targets(project), input.targetId, '対象');
  const targetHash = fingerprint(project, target);
  if (input.targetHash !== targetHash)
    throw new Error('対象が変更されました。再読み込みしてください。');
  const run = {
    id: createId('INSPECTION'),
    targetId: target.id,
    targetTitle: target.title,
    targetHash,
    specIds: target.specIds ?? [],
    checklistId: table.id,
    title: table.title,
    purpose: table.purpose,
    items: table.items.map((item) => ({ ...item, status: 'pending' })),
  };
  const basis = reviewBasis(project, target);
  if (basis) run.reviewBasis = basis;
  if (target.id.startsWith('CHANGE-')) Object.assign(run, noteMaterials(project, target));
  project.inspections.push(run);
  upsertRecord(project, { id: run.id, title: run.title, specIds: run.specIds });
  linkRecords(project, { fromId: run.id, toId: target.id, relation: 'inspects' });
  linkRecords(project, { fromId: run.id, toId: table.id, relation: 'uses' });
  return run;
}
