import React from 'react';
import { api } from '../../api/client.js';
import { saveFold, savedFold } from '../../shared/fold.js';
import { completionRate, nextTab, stateOf, tabOf, taskStates, taskTabs } from '../../shared/task-status.js';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import {
  Circle,
  Play,
  Clock,
  Check,
  Pause,
  File,
  Funnel,
  Search,
  ChevronDown,
  ArrowDown,
  FileCode2,
  GitBranch,
  ListChecks,
  Workflow,
  ShieldCheck,
} from 'lucide-react';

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
    // 共通ナビの移動処理を通し、作業中のタスクを引き継ぐ。
    const link = document.createElement('a');
    link.href = '/review?' + new URLSearchParams({ view }) + location.hash;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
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
      {createPortal(<Steps steps={state?.steps ?? []} />, document.getElementById('flow'))}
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
                      ? 'dash:text-[var(--task-awaiting)]'
                      : 'dash:text-[#b6c6db]')
                  }
                >
                  {statuses[i]}
                </span>
              </span>
            </Jump>
            {createPortal(<Icon size={21} aria-hidden="true" />, slots[i])}
          </React.Fragment>
        ))}
      </nav>
      {state?.pending && (
        <p className="pending-step dash:flex dash:flex-wrap dash:items-center dash:gap-x-3 dash:text-sm">
          <strong className="dash:text-[var(--task-awaiting)]">CLI 工程・承認待ち</strong>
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
  root.render(<Dashboard state={current} task={nav.dataset.review} />);
}
const icons = {
  pending: Circle,
  in_progress: Play,
  awaiting_approval: Clock,
  done: Check,
  paused: Pause,
};
function Status({ status }) {
  const name = taskStates[status] ?? taskStates.unknown;
  const Icon = icons[status] ?? Circle;
  return (
    <span className={'task-badge ' + status}>
      <Icon aria-hidden="true" size="1.1em" />
      {name}
    </span>
  );
}
function Ring({ value }) {
  const ref = React.useRef(null);
  React.useEffect(() => {
    const ctx = ref.current.getContext('2d');
    const done = getComputedStyle(ref.current).getPropertyValue('--task-done-line');
    ctx.lineWidth = 30;
    for (const [percent, color] of [
      [100, '#435262'],
      [value, done],
    ]) {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.arc(150, 150, 135, -Math.PI / 2, (percent / 50 - 0.5) * Math.PI);
      ctx.stroke();
    }
  }, [value]);
  return (
    <div className="completion" role="progressbar" aria-label="タスク完了率" aria-valuenow={value}>
      <canvas ref={ref} width="300" height="300" />
      <strong>
        {value}
        <small>%</small>
      </strong>
    </div>
  );
}
// 件数と状態は閉じても見出しに残す。利用者が選んだ開閉だけを一覧名で記録する。
function Fold({ name, title, heading: Heading = 'h3', count, note, initial = true, children }) {
  const [open, setOpen] = React.useState(() => savedFold(name, initial));
  return (
    <details className="fold" open={open}>
      <summary
        onClick={(event) => {
          event.preventDefault();
          saveFold(name, !open);
          setOpen(!open);
        }}
      >
        <Heading className="fold-title">{title}</Heading>
        <span className="fold-count">{count}件</span>
        {note && <span className="fold-note">{note}</span>}
      </summary>
      {children}
    </details>
  );
}
function Progress({ state, done, link }) {
  const { design, review, tests, total, next } = state.dashboard;
  const candidate = state.tasks.find((t) => t.id === next?.taskId && t.planId === next.planId);
  const stages = [
    ['設計ありの仕様', ...design],
    ['実装完了', done, state.tasks.length],
    ['レビュー判定済み', ...review],
    ['試験成功', tests.passed, total],
  ];
  return (
    <section className="stages" aria-label="工程別進捗">
      <div className="stage-counts">
        {stages.map(([label, count, size]) => (
          <div key={label}>
            {label} <strong>{size ? count + ' / ' + size : '未確認'}</strong>
          </div>
        ))}
      </div>
      <div className="next-work">
        <h2>次の作業</h2>
        {candidate ? (
          <>
            <a href={link(candidate)}>{candidate.title}</a>
            <span>{next.reason}</span>
          </>
        ) : (
          <span>
            {next?.disabled ? '提案はオフです' : '候補なし（状態・依存を確認できる作業のみ）'}
          </span>
        )}
      </div>
      <div className="test-gaps">
        {Object.entries({
          pending: '未試験',
          mismatch: '試験結果の不一致',
          failed: '実行エラー',
          unknown: '未確認',
        }).map(([kind, label]) => {
          const rows = tests[kind];
          const text = label + ' ' + rows.length + '件';
          if (!rows.length) return <span key={kind}>{text}</span>;
          return (
            <Fold
              key={kind}
              name={'home-tests-' + kind}
              title={label}
              heading="span"
              count={rows.length}
              initial={false}
            >
              {rows.map((row) => (
                <a
                  key={row.id}
                  href={
                    '/testing?' +
                    new URLSearchParams({
                      step: kind === 'pending' ? 'record' : 'results',
                      projectId: state.projectId,
                      caseId: row.id,
                    }) +
                    location.hash
                  }
                >
                  {row.title}
                </a>
              ))}
            </Fold>
          );
        })}
      </div>
      <small>{!total && '試験ケース未登録。'}文書照合は未確認（結果の保存なし）</small>
    </section>
  );
}

function TaskTabs({ tab, counts, onSelect }) {
  const bar = React.useRef(null);
  return (
    <div className="task-tabs" role="tablist" aria-label="タスクの状態" ref={bar}>
      {Object.entries(taskTabs).map(([key, label]) => (
        <button
          key={key}
          type="button"
          role="tab"
          id={'home-tab-' + key}
          data-tab={key}
          aria-controls="home-tasks"
          aria-selected={key === tab}
          tabIndex={key === tab ? 0 : -1}
          onClick={() => onSelect(key)}
          onKeyDown={(event) => {
            const next = nextTab(event.key, key);
            if (!next) return;
            event.preventDefault();
            onSelect(next);
            bar.current.querySelector('[data-tab=' + next + ']').focus();
          }}
        >
          {label} <span>{counts[key]}件</span>
        </button>
      ))}
    </div>
  );
}
// 画面に戻ると案件の再確認で描画し直す。同じ案件ならタブと検索条件を引き継ぐ。
let kept = {};
function Home({ state }) {
  const initial = state.projectId && kept.projectId === state.projectId ? kept : {};
  const [all, showAll] = React.useState(false);
  const [query, search] = React.useState(initial.query ?? '');
  const [status, filter] = React.useState(initial.status ?? '');
  const [tab, setTab] = React.useState(initial.tab ?? 'active');
  const [open, setOpen] = React.useState({
    active: savedFold('home-active'),
    done: savedFold('home-done'),
  });
  // 検索や絞り込みの結果を、閉じた一覧の中に隠さない。利用者が選んだ開閉としては記録しない。
  const reveal = (key) => setOpen((value) => ({ ...value, [key]: true }));
  const toggle = (event) => {
    event.preventDefault();
    saveFold('home-' + tab, !open[tab]);
    setOpen({ ...open, [tab]: !open[tab] });
  };
  React.useEffect(() => {
    if (state.projectId) kept = { projectId: state.projectId, query, status, tab };
  }, [state.projectId, query, status, tab]);
  const tasks = state?.tasks ?? [];
  const approvals = tasks.filter((t) => t.status === 'awaiting_approval');
  const diff = approvals.find((t) => t.review) ?? approvals[0];
  const done = tasks.filter((t) => t.status === 'done').length;
  const matches = tasks.filter(
    (t) =>
      (!status || status === t.status) &&
      t.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const visible = matches.filter((t) => tabOf(t.status) === tab);
  const searching = Boolean(query.trim() || status);
  const other = tab === 'done' ? 'active' : 'done';
  const elsewhere = matches.length - visible.length;
  const counts = { active: tasks.filter((t) => tabOf(t.status) === 'active').length };
  counts.done = tasks.length - counts.active;
  const notes = [
    searching && '条件に一致 ' + visible.length + '件',
    tab === 'active' && approvals.length > 0 && '承認待ち ' + approvals.length + '件',
  ]
    .filter(Boolean)
    .join('・');
  const selectTab = (next) => {
    if (next === tab) return;
    setTab(next);
    showAll(false);
    // もう一方のタブにしかない状態の条件を残すと、常に0件になる。
    if (status && tabOf(status) !== next) filter('');
  };
  const selectStatus = (next) => {
    filter(next);
    if (!next) return;
    reveal(tabOf(next));
    if (tabOf(next) === tab) return;
    setTab(tabOf(next));
    showAll(false);
  };
  const link = (task, review = false) => {
    const params = new URLSearchParams({
      view: review ? 'blocks' : 'list',
      projectId: state.projectId,
      taskId: task.id,
    });
    if (task.planId) params.set('planId', task.planId);
    return (review ? '/review?' : '/tasks?') + params + location.hash;
  };
  return (
    <>
      <h1 className="assist">ダッシュボード</h1>
      {state?.message ? (
        <p role="status">{state.message}</p>
      ) : (
        <>
          <div className="metrics">
            <Ring value={completionRate(done, tasks.length)} />
            {Object.entries({
              all: tasks.length,
              in_progress: tasks.filter((t) => t.status === 'in_progress').length,
              awaiting_approval: approvals.length,
              done,
            }).map(([key, count]) => (
              <div key={key}>
                {key === 'all' ? '全タスク' : <Status status={key} />}
                <strong>{count}</strong>
              </div>
            ))}
          </div>
          {state.dashboard && <Progress state={state} done={done} link={link} />}
          <div className="home-grid">
            <div>
              <div className="task-tools dash:flex dash:items-center dash:flex-wrap">
                <h2>タスク一覧</h2>
                <label>
                  <Search aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="タスクを検索"
                    placeholder="タスクを検索"
                    value={query}
                    onChange={(e) => {
                      search(e.target.value);
                      reveal(tab);
                    }}
                  />
                </label>
                <label>
                  <Funnel aria-hidden="true" />
                  <select
                    aria-label="状態でフィルター"
                    value={status}
                    onChange={(e) => selectStatus(e.target.value)}
                  >
                    <option value="">フィルター</option>
                    {Object.entries(taskStates).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown aria-hidden="true" />
                </label>
              </div>
              <TaskTabs tab={tab} counts={counts} onSelect={selectTab} />
              <div id="home-tasks" role="tabpanel" aria-labelledby={'home-tab-' + tab}>
                <details className="fold" open={open[tab]}>
                  <summary onClick={toggle}>
                    <h3 className="fold-title">
                      <span className="assist">{taskTabs[tab]}の</span>一覧
                    </h3>
                    <span className="fold-note">{notes}</span>
                  </summary>
                  <table>
                    <thead>
                      <tr>
                        <th>タスク</th>
                        <th>状態</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.slice(0, all ? undefined : 5).map((t) => (
                        <tr key={t.id}>
                          <td>
                            <a href={link(t)}>{t.title}</a>
                          </td>
                          <td>
                            <Status status={t.status} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {visible.length > 5 && (
                    <button className="more" aria-expanded={all} onClick={() => showAll(!all)}>
                      {all ? '5件に戻す' : '全' + visible.length + '件を表示'}
                    </button>
                  )}
                  {!visible.length && (
                    <p role="status">
                      {!tasks.length
                        ? 'タスクがありません。実装計画からタスクを登録してください。'
                        : searching
                          ? '条件に一致するタスクはありません。'
                          : 'このタブにタスクはありません。'}
                    </p>
                  )}
                </details>
                {elsewhere > 0 && (searching || !visible.length) && (
                  <p className="other-tab" role="status">
                    「{taskTabs[other]}」タブに{searching && '条件に一致する'}タスクが{elsewhere}件あります。
                    <button type="button" onClick={() => {
                        selectTab(other);
                        reveal(other);
                      }}>
                      「{taskTabs[other]}」タブを表示
                    </button>
                  </p>
                )}
              </div>
            </div>
            <aside>
              <Fold name="home-approvals" title="承認待ち" heading="h2" count={approvals.length}>
                {approvals.map((t) => (
                  <a key={t.id} href={link(t, true)}>
                    <File aria-hidden="true" />
                    {t.title}
                  </a>
                ))}
              </Fold>
              {diff ? (
                <a className="review-action" href={link(diff, true)}>
                  <GitBranch aria-hidden="true" />
                  差分を確認
                </a>
              ) : (
                <p>承認待ちのタスクはありません。</p>
              )}
            </aside>
          </div>
        </>
      )}
      {state?.pending && (
        <p className="pending-step">
          {state.pending}
          <Jump target="review-label">工程の差分を見る</Jump>
        </p>
      )}
    </>
  );
}
let revision = 0;
function publish(state) {
  nav.dispatchEvent(
    new CustomEvent('ach:waiting', {
      detail: state.tasks?.filter((t) => t.status === 'awaiting_approval').length ?? 0,
    }),
  );
  root.render(<Home key={state.projectId} state={state} />);
}
async function overview() {
  const version = ++revision;
  const projectId = nav.dataset.activeProjectId;
  const ready = nav.dataset.projectState === 'ready';
  publish({
    message: nav.dataset.projectState === 'error' ? '案件を取得できません。' : '進捗を読み込み中…',
  });
  if (!ready) return;
  try {
    const [state, project] = await Promise.all([
      api('/api/state', { cache: 'no-store' }),
      projectId && api('/api/implementation?dashboard', { cache: 'no-store' }),
    ]);
    if (version !== revision) return;
    if (
      (state.activeProjectId ?? '') !== projectId ||
      (projectId &&
        (project.projectId !== projectId ||
          project.gitRoot !== state.gitRoot ||
          project.selectionRevision !== state.selectionRevision))
    ) {
      publish({ message: '案件が変更されました。再読み込みしてください。' });
      return;
    }
    const latest = new Map((project?.changes ?? []).map((c) => [c.taskId, c]));
    // 承認画面と同じく各タスクの最新の変更案だけを照合する。
    const tasks = (project?.tasks ?? []).map((task) => {
      const c = latest.get(task.id),
        impact = project.impacts[task.id];
      const review =
        state.gitRoot &&
        c?.status === 'proposed' &&
        !c.blockedReason &&
        impact?.id &&
        impact.id === c.impact?.id &&
        impact.root === state.gitRoot &&
        c.impact.root === state.gitRoot;
      return {
        ...task,
        review,
        status: review && !task.checkpoint ? 'awaiting_approval' : stateOf(task),
      };
    });
    publish({
      tasks,
      dashboard: project?.dashboard,
      projectId,
      pending: state.plan?.steps.find((s) => s.status === 'proposed')?.title,
      message: projectId ? '' : '案件管理からプロジェクトを登録・選択してください。',
    });
  } catch {
    if (version === revision)
      publish({ message: '進捗を取得できません。案件と接続を確認して再読み込みしてください。' });
  }
}
if (home) {
  document.getElementById('overview').hidden = true;
  document.addEventListener('ach:project-state', overview);
  overview();
} else {
  document.addEventListener('ach:dashboard', (event) => {
    event.preventDefault();
    current = event.detail;
    render();
  });
  nav.addEventListener('ach:review', render);
  render();
}
