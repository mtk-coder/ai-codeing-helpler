import React from 'react';
import { api } from '../../api/client.js';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { ArrowDown, FileCode2, GitBranch, ListChecks, Workflow, ShieldCheck } from 'lucide-react';

const destinations = [
  ['impl-title', FileCode2, '実装支援'],
  ['cli-title', ListChecks, '工程承認'],
  ['flow-label', Workflow, '工程フロー'],
  ['summary-label', GitBranch, 'Git 状態'],
];
const taskLabels = {
  pending: '承認待ち',
  partial: '一部承認済み',
  approved: '承認済み',
  empty: '提案なし',
};
const nav = document.getElementById('app-nav');
const home = Boolean(document.getElementById('destinations'));
const views = {
  'impl-title': 'impact',
  'blocks-title': 'blocks',
  'cli-title': 'cli',
  'flow-label': 'cli',
  'review-label': 'cli',
  'summary-label': 'git',
};
function jump(target) {
  if (nav.dataset.projectState === 'switching') return;
  const view = views[target];
  if (home) {
    const query = new URLSearchParams({ view });
    if (target === 'blocks-title' && current?.selection)
      for (const [key, value] of Object.entries(current.selection)) query.set(key, value);
    location.assign('/review?' + query + location.hash);
    return;
  }
  if (document.body.dataset.view !== view)
    document.dispatchEvent(new CustomEvent('ach:workflow', { detail: view }));
  document.getElementById(target)?.focus();
}
const root = createRoot(document.querySelector('.review-dashboard > header'));
const slots = home
  ? []
  : destinations.map(([id]) => {
      const slot = document.createElement('span');
      document.getElementById(id).prepend(slot);
      return slot;
    });
function Jump({ target, children, className }) {
  return (
    <button data-target={target} className={className} onClick={() => jump(target)}>
      {children}
      <ArrowDown size={16} aria-hidden="true" />
    </button>
  );
}
function Steps({ steps }) {
  return steps.map((step) => (
    <li className={step.status} key={step.id}>
      <div className="dash:flex dash:flex-wrap dash:items-center dash:justify-between dash:gap-2">
        <h4>{step.title}</h4>
        <span className="chip">{step.label}</span>
      </div>
      <dl>
        {step.fields.map(([name, value]) => (
          <React.Fragment key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </React.Fragment>
        ))}
      </dl>
    </li>
  ));
}
function Dashboard({ state, task }) {
  const pendingTask = task === 'pending' || task === 'partial';
  const statuses = [
    taskLabels[task] ?? 'タスク単位',
    state?.pending ? '承認待ち' : state?.plan ? '計画あり' : state ? '計画なし' : '未確認',
    state?.steps.length ? state.applied + ' / ' + state.steps.length + ' 適用済み' : '工程一覧',
    state ? (state.changed ? '変更あり' : '変更なし') : '未確認',
  ];
  return (
    <>
      {!home && createPortal(<Steps steps={state?.steps ?? []} />, document.getElementById('flow'))}
      <div className="dash:flex dash:flex-wrap dash:items-center dash:justify-between dash:gap-3">
        <div>
          <h1>{home ? 'ダッシュボード' : '差分確認・承認'}</h1>
          <p className="dash:flex dash:items-start dash:gap-2 dash:text-sm dash:text-[#bbc9db]">
            <ShieldCheck size={17} aria-hidden="true" className="dash:mt-0.5 dash:shrink-0" />
            承認した範囲だけをステージします。コミットは手動です。
          </p>
        </div>
        {(pendingTask || state?.pending) && (
          <Jump
            target={pendingTask ? 'blocks-title' : 'review-label'}
            className="primary dash:flex dash:items-center dash:gap-2"
          >
            {pendingTask ? 'タスクの差分を見る' : '工程の差分を見る'}
          </Jump>
        )}
      </div>
      <nav
        aria-label="変更レビュー内の移動"
        className="dash:grid dash:grid-cols-2 dash:min-[761px]:grid-cols-4 dash:gap-2 dash:mt-4"
      >
        {destinations.map(([id, Icon, label], i) => (
          <React.Fragment key={id}>
            <Jump
              target={id}
              className="shortcut dash:flex dash:items-center dash:justify-between dash:text-left dash:gap-1"
            >
              <span>
                <span className="dash:block">{label}</span>
                <span
                  className={
                    'dash:block dash:text-[13px] dash:font-medium ' +
                    ((i === 0 && pendingTask) || (i === 1 && state?.pending)
                      ? 'dash:text-[#ffcd81]'
                      : 'dash:text-[#b6c6db]')
                  }
                >
                  {statuses[i]}
                </span>
              </span>
            </Jump>
            {!home && createPortal(<Icon size={21} aria-hidden="true" />, slots[i])}
          </React.Fragment>
        ))}
      </nav>
      {state?.pending && (
        <p className="pending-step dash:flex dash:flex-wrap dash:items-center dash:gap-x-3 dash:text-sm">
          <strong className="dash:text-[#ffcd81]">CLI 工程・承認待ち</strong>
          {state.pending}
          {pendingTask && (
            <Jump target="review-label" className="dash:inline-flex dash:items-center dash:gap-1">
              工程の差分へ
            </Jump>
          )}
        </p>
      )}
    </>
  );
}
// /ui.js で照合が完了した最新の状態のみ反映する。
let current = null;
function render() {
  root.render(<Dashboard state={current} task={home ? current?.task : nav.dataset.review} />);
}
document.addEventListener('ach:dashboard', (event) => {
  event.preventDefault();
  current = event.detail;
  render();
});
nav.addEventListener('ach:review', render);
// 入口では概要だけを表示する。承認は遷移先で改めて案件・分析・差分を照合する。
let revision = 0;
async function overview() {
  const version = ++revision;
  current = null;
  render();
  if (nav.dataset.projectState !== 'ready') return;
  const projectId = nav.dataset.activeProjectId;
  try {
    const [state, project] = await Promise.all([
      api('/api/state', { cache: 'no-store' }),
      projectId && api('/api/implementation', { cache: 'no-store' }).catch(() => null),
    ]);
    if (version !== revision || (state.activeProjectId ?? '') !== projectId || !state.gitRoot)
      return;
    const steps = state.plan?.steps ?? [];
    current = {
      plan: state.plan?.title,
      steps,
      applied: steps.filter((s) => s.status === 'applied').length,
      pending: steps.find((s) => s.status === 'proposed')?.title,
      changed: Boolean(state.summary.status),
    };
    if (project?.projectId === projectId && project.gitRoot === state.gitRoot) {
      const pending = project.changes.findLast(
        (c) =>
          c.status === 'proposed' &&
          !c.blockedReason &&
          c.impact?.id &&
          c.impact.id === project.impacts[c.taskId]?.id &&
          c.impact.root === state.gitRoot &&
          project.impacts[c.taskId].root === state.gitRoot,
      );
      const task = pending && project.tasks.find((t) => t.id === pending.taskId);
      if (task) {
        current.task = pending.approvals.length ? 'partial' : 'pending';
        current.selection = { projectId, taskId: task.id };
        if (task.planId) current.selection.planId = task.planId;
      }
    }
    render();
  } catch {
    // 状態の取得に失敗した場合も、認証付きの作業リンクは利用できる。
  }
}
if (home) {
  document.addEventListener('ach:project-state', overview);
  overview();
} else render();
