import { needsReview } from '../inspection/checklists.mjs';
import { owned, standings } from '../security/standing.mjs';
import { current, replacementKey, selectionConditions } from '../testing/current.mjs';
import { digest } from '../../core/patch.mjs';
import { nonfunctionalEvidence } from '../design/nonfunctional.mjs';

const labels = ['失敗', '古い結果', '不足', '未確認', '確認済み'];
const [failed, stale, missing, unknown, ok] = labels;
const routes = {
  仕様: ['/design?view=documents', '仕様を確認'],
  設計: ['/design?view=documents', '設計を確認'],
  実装計画: ['/design?view=plans', '計画を確認'],
  タスク: ['/tasks?view=list', 'タスクを確認'],
  実装: ['/review?view=blocks', '差分を確認'],
  レビュー: ['/inspection?view=check', '観点を確認'],
  セキュリティ: ['/security?view=scan', '再検査'],
  テスト: ['/testing?step=results', '結果を確認'],
};

// 同じ対象・観点表の再検査だけで旧結果を置き換える。別の表の失敗は残す。
function latest(rows, key) {
  return [...new Map(rows.map((row) => [key(row), row])).values()];
}

function selectionState(project, change) {
  const receipt = change.lastTest;
  if (
    !receipt.conditions ||
    !receipt.patchDigest ||
    !receipt.targets?.length ||
    !change.targetVersion ||
    !change.resultId ||
    !change.taskId ||
    typeof change.patch !== 'string'
  )
    return unknown;
  if (
    digest(change.patch) !== change.digest ||
    receipt.conditions !== selectionConditions(project, change, receipt)
  )
    return stale;
  return receipt.status === 'failed' && receipt.basis && project.toolSettings?.runner
    ? failed
    : unknown;
}

// 同一の設計・シナリオ・試験条件で後から再生成した現行ケースだけが旧版を置換する。
// 同じ条件でも現行の失敗を他のケースで消さず、保存済みの実行履歴は変更しない。
function activeCases(project, tests) {
  const replacements = new Set();
  const active = [];
  for (const test of tests.toReversed()) {
    const key = replacementKey(test);
    const state =
      !test.sourceHash || !Array.isArray(test.specIds)
        ? unknown
        : current(project, test)
          ? ok
          : stale;
    if (state === stale && replacements.has(key)) continue;
    if (state === ok) replacements.add(key);
    active.push({ test, state });
  }
  return active.reverse();
}

// 非機能要件は画面だけに示す。AI へ渡す集計（shared）には加えない。
export function phaseGate(project, { shared = false } = {}) {
  const local = (rows) => owned(project, rows);
  const records = local(project.records);
  const indexed = new Set(records.map((r) => r.id));
  const documents = local(project.documents);
  const tasks = local(project.tasks);
  const plans = local(project.plans);
  const basis = {
    ...project,
    records,
    documents,
    links: local(project.links),
    checklists: local(project.checklists),
  };
  const phases = Object.entries(routes).map(([phase, [href, action]]) => ({
    phase,
    href,
    action,
    evidence: [],
  }));
  function add(phase, state, reason, ...ids) {
    const row = { state, reason, ids: ids.filter(Boolean) };
    phases.find((p) => p.phase === phase).evidence.push(row);
    return row;
  }
  const specs = documents.filter((d) => d.type === 'SPEC');
  const designs = documents.filter((d) => d.type === 'DESIGN');
  for (const doc of [...specs, ...designs]) {
    const name = doc.type === 'SPEC' ? '仕様' : '設計';
    if (!indexed.has(doc.id)) add(name, unknown, '索引を確認', doc.id);
    else if (typeof doc.content !== 'string') add(name, unknown, '本文を確認', doc.id);
    else if (!doc.content.trim()) add(name, missing, '本文なし', doc.id);
    else if (
      name === '設計' &&
      (!doc.specIds?.length || doc.specIds.some((id) => !specs.some((s) => s.id === id)))
    )
      add(name, missing, '関連仕様なし', doc.id);
    else add(name, ok, '本文あり', doc.id);
  }
  for (const spec of specs) {
    if (!designs.some((d) => d.specIds?.includes(spec.id)))
      add('設計', missing, '仕様に対応する設計なし', spec.id);
    if (!plans.some((p) => p.specIds?.includes(spec.id)))
      add('実装計画', missing, '仕様に対応する計画なし', spec.id);
  }
  for (const plan of plans) {
    if (!indexed.has(plan.id)) add('実装計画', unknown, '索引を確認', plan.id);
    else if (!plan.steps?.length) add('実装計画', missing, '工程なし', plan.id);
    else if (plan.material?.review) add('実装計画', stale, '出典の変更を再確認', plan.id);
    else if (
      !plan.sourceIds?.length ||
      plan.sourceIds.some((id) => !documents.some((d) => d.id === id))
    )
      add('実装計画', unknown, '出典を確認', plan.id);
    else add('実装計画', ok, plan.steps.length + '工程', plan.id);
    for (const step of plan.steps ?? [])
      if (!tasks.some((t) => t.planId === plan.id && t.stepId === step.id))
        add('タスク', missing, '工程からタスクを生成', plan.id, step.id);
  }
  const changes = records.filter((r) => r.id.startsWith('CHANGE-') && r.status !== 'superseded');
  for (const task of tasks) {
    const blocked = task.dependsOn?.filter(
      (id) => !tasks.some((t) => t.id === id && t.status === 'done'),
    );
    if (blocked?.length) add('タスク', missing, '先行タスク未完了', task.id, ...blocked);
    else if (!indexed.has(task.id) || !plans.some((p) => p.id === task.planId) || !blocked)
      add('タスク', unknown, '所属・依存関係を確認', task.id);
    else if (task.status === 'done') add('タスク', ok, '完了登録あり', task.id);
    else if (['pending', 'in_progress', 'awaiting_approval'].includes(task.status))
      add('タスク', missing, task.status === 'awaiting_approval' ? '承認待ち' : '未完了', task.id);
    else add('タスク', unknown, '状態不明', task.id);
    if (!changes.some((c) => c.taskId === task.id))
      add('実装', unknown, '対応する変更案を確認', task.id);
  }
  const reviews = local(project.inspections).filter((r) => r.purpose === 'review');
  const scans = standings(project);
  const cases = local(project.testCases);
  for (const change of changes) {
    const id = change.id;
    if (change.status === 'proposed')
      add('実装', missing, change.approvals?.length ? '部分承認・残差分あり' : '未承認', id);
    else if (
      change.status === 'applied' &&
      change.digest &&
      change.approvals?.at(-1)?.changeId === id &&
      change.approvals.at(-1).digest === change.digest &&
      typeof change.patch === 'string' &&
      digest(change.patch) === change.digest
    )
      add('実装', ok, '最終承認の差分と一致', id);
    else add('実装', unknown, '承認記録を確認', id);
    if (change.lastTest && local([change.lastTest]).length)
      add('実装', selectionState(project, change), '直近の選択範囲の試験', id);
    const runs = latest(
      reviews.filter((r) => r.targetId === id),
      (r) => r.checklistId,
    );
    if (!runs.length) add('レビュー', missing, '変更案の確認履歴なし', id);
    for (const run of runs) {
      const table = basis.checklists.find(
        (t) => t.id === run.checklistId && t.purpose === 'review',
      );
      const items = run.items ?? [];
      const record = (state, reason) => add('レビュー', state, reason, id, run.id);
      if (!run.targetHash || !items.length) record(unknown, '照合根拠なし');
      else if (
        needsReview(basis, run) ||
        table?.items?.length !== items.length ||
        items.some((i) => !table.items.some((t) => t.id === i.id && t.text === i.text))
      )
        record(stale, '対象・観点表を再確認');
      else if (items.some((i) => i.status === 'fail')) record(failed, '不合格項目あり');
      else if (items.every((i) => i.status === 'pass')) record(ok, '全項目合格');
      else record(unknown, '未判定項目あり');
    }
    const results = scans.filter((r) => r.change?.id === id);
    if (!results.some((r) => r.result.changeId === id)) add('セキュリティ', missing, '検査履歴なし', id);
    for (const { result, standing, latest: newest } of results) {
      const record = (state, reason) =>
        add('セキュリティ', state, (newest ? '' : '以前の検査：') + reason, id, result.id);
      // 再検査だけでは外せない結果があるため、確認済みにできる履歴へも案内する。
      const open = (state, reason) =>
        Object.assign(record(state, reason), {
          href: '/security?view=history',
          action: '検査履歴で確認',
        });
      if (standing === 'stale' && (!result.table?.id || !result.changeDigest || !result.findings))
        open(unknown, '照合根拠なし');
      else if (standing === 'stale') open(stale, '対象・検査条件を再確認');
      else if (standing === 'found')
        open(failed, '指摘候補 ' + result.findings.length + '件を確認');
      else if (standing === 'carried')
        open(failed, '再提案前の変更案の指摘候補 ' + (result.findings?.length ?? 0) + '件を確認');
      else if (standing === 'confirmed') record(ok, '人が確認済み');
      // 指摘のない結果は、観点表ごとの最新だけを根拠に示す。
      else if (standing === 'ok' && newest) record(ok, '指摘候補なし');
    }
    const tests = cases.filter((t) => t.changeId === id);
    if (!tests.length) add('テスト', missing, 'ケースなし', id);
    for (const { test, state } of activeCases(basis, tests)) {
      const run = local(test.runs).findLast(
        (r) =>
          (!Object.hasOwn(r, 'caseId') || r.caseId === test.id) &&
          (!Object.hasOwn(r, 'changeId') || r.changeId === id),
      );
      const record = (state, reason) => add('テスト', state, reason, id, test.id, run?.id);
      if (state === unknown) record(unknown, '照合根拠なし');
      else if (state === stale) record(stale, '設計・変更案・観点から再生成');
      else if (test.proposal?.incomplete) record(unknown, '候補の条件を確認');
      else if (!run?.id || (run.status !== test.status && run.status !== 'failed'))
        record(unknown, '未実行または記録不一致');
      else if (run.status === 'failed') record(failed, '最新の実行が失敗');
      else if (run.status === 'passed') record(ok, '最新の実行が成功');
      else record(unknown, '実行状態不明');
    }
  }
  // 非機能要件の行と並んでも、何がないのかと解消先が分かるようにする。
  const [spec] = phases;
  if (!spec.evidence.length)
    Object.assign(add(spec.phase, missing, '仕様書が未登録'), {
      href: spec.href,
      action: spec.action,
    });
  for (const p of phases) {
    if (!p.evidence.length)
      add(
        p.phase,
        ['設計', '実装計画', 'タスク'].includes(p.phase) ? missing : unknown,
        '対象なし',
      );
    if (p.phase === '仕様' && !shared)
      for (const { state, reason } of nonfunctionalEvidence(project))
        Object.assign(add(p.phase, state, reason), {
          href: '/design?view=nonfunctional',
          action: '非機能要件を入力',
        });
    p.counts = labels.flatMap((state) => {
      const count = p.evidence.filter((e) => e.state === state).length;
      return count ? [state + ' ' + count + '件'] : [];
    });
  }
  return phases;
}

// 入力の状況が AI へ伝わらないよう、案件によらず同じ文にする。
const excluded =
  '対象外　非機能要件はこの結果に含みません。タスク画面の工程確認で確認してください';

// 相談では自由入力・識別子を一切含めない。
export function gateSummary(project) {
  return [
    ...phaseGate(project, { shared: true }).map((p) => p.phase + '　' + p.counts.join('、')),
    excluded,
  ].join('\n');
}

export function gateTool(project) {
  const phases = phaseGate(project, { shared: true });
  const states = phases.flatMap((p) => p.evidence.map((e) => e.state));
  const status = states.includes(failed)
    ? 'failed'
    : states.every((s) => s === ok)
      ? 'passed'
      : 'skipped';
  const details = phases.flatMap((p) =>
    p.evidence.map((e) =>
      [p.phase, e.state, e.reason, ...e.ids, e.action ?? p.action, e.href ?? p.href].join(' '),
    ),
  );
  // 判定は変えず、見ていない範囲だけを伝える。
  return { name: 'check_phase_gate', status, details: [...details, excluded] };
}
