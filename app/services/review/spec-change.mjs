import { digest } from '../../core/patch.mjs';
import { comparable, textVersion } from '../../core/version.mjs';
import { requireTool, specTool, specSources, settingsRevision } from './tools.mjs';

export const normalizeSpec = (text) => text.replace(/\r\n?/g, '\n');
export function hasRevision(project, doc) {
  const old = project.specRevisions?.[doc.id];
  return (
    doc.type === 'SPEC' &&
    old?.revision &&
    old.projectId === project.id &&
    old.id === doc.id &&
    typeof old.content === 'string' &&
    normalizeSpec(old.content) !== normalizeSpec(doc.content)
  );
}
const hash = (value) => digest(JSON.stringify(value));
const excerpt = (text, width) =>
  text.length <= width ? text : text.slice(0, width).toWellFormed() + '…';

// 行の挿入で後続全部が変更扱いにならないよう共通部分を除外する。
// 大きな差分では二次メモリを使わず、変更区間全体を示す。
export function difference(before, after, { rows = 200, width: widest = 240 } = {}) {
  const lines = (s) => normalizeSpec(s).split('\n');
  const a = lines(before),
    b = lines(after);
  let i = 0,
    m = a.length,
    n = b.length;
  while (i < m && i < n && a[i] === b[i]) i++;
  while (m > i && n > i && a[m - 1] === b[n - 1]) {
    m--;
    n--;
  }
  const start = i,
    width = n - i + 1,
    size = (m - i + 1) * width;
  const dp = size <= 1000000 ? new Uint32Array(size) : null;
  const at = (x, y) => (x - start) * width + y - start;
  if (dp)
    for (let x = m - 1; x >= i; x--)
      for (let y = n - 1; y >= i; y--)
        dp[at(x, y)] =
          a[x] === b[y] ? 1 + dp[at(x + 1, y + 1)] : Math.max(dp[at(x + 1, y)], dp[at(x, y + 1)]);
  const changes = [];
  let j = i;
  while (i < m || j < n) {
    if (dp && i < m && j < n && a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    const old = i < m && (!dp || j === n || dp[at(i + 1, j)] >= dp[at(i, j + 1)]);
    const index = old ? i++ : j++;
    const line = (old ? a : b)[index];
    changes.push({
      side: old ? '旧' : '新',
      line: index + 1,
      text: excerpt(line, widest),
      truncated: line.length > widest,
    });
    if (changes.length === rows) break;
  }
  const rest = i < m || j < n;
  return { changes, rest, partial: !dp || rest || changes.some((c) => c.truncated) };
}

// 見直す対象を語句で探す行と語の上限。
const searched = { rows: 200, width: 240 },
  words = 40;

// 人が見る画面では、行数と長さで省略しない。版と同じ基準で、行末の空白などの違いは示さない。
export const fullDifference = (before, after) =>
  difference(comparable(before), comparable(after), { rows: Infinity, width: Infinity });

function live(project, row) {
  return (
    row &&
    !row.deleted &&
    !row.deletedAt &&
    !row.historical &&
    !project.retiredIds?.includes(row.id) &&
    (row.projectId === undefined || row.projectId === project.id)
  );
}

// base は利用者が画面で選んだ比較元 { digest, content }。省略時は直前の版と比べる。
export function analyze(project, specId, { local = false, base } = {}) {
  // ID、タイトルや語句一致も参照情報。索引を走査する前に全経路で照合する。
  for (const name of [specTool, ...specSources]) requireTool(project, name);
  const records = new Map(project.records.filter((r) => live(project, r)).map((r) => [r.id, r]));
  const valid = (row) => live(project, row) && records.has(row.id);
  const docs = (project.documents ?? []).filter(valid);
  const spec = docs.find((d) => d.id === specId && d.type === 'SPEC');
  const previous = project.specRevisions?.[specId];
  if (!spec || (!base && !hasRevision(project, spec))) return null;
  const { rest, ...diff } = difference(base?.content ?? previous.content, spec.content, searched);
  if (!diff.changes.length) return null;
  // 改訂の ID は今の仕様ごとに変わる。比較元を変えても、同じ対象の修正タスクを二重に作らせない。
  // 改訂の ID がない仕様書だけは比較元ごとの値になるため、比較元を変えると二重に作れる。
  const own = previous?.projectId === project.id && previous.id === specId && previous.revision;
  const revision = own || hash([specId, base.digest, textVersion(spec.content)]);
  const plans = (project.plans ?? []).filter(valid);
  const tasks = (project.tasks ?? []).filter(valid);
  const byTask = new Map(tasks.map((t) => [t.id, t]));
  const manual = (row, columns, planId = '') =>
    (project.traceLinks ?? []).some(
      (l) =>
        live(project, l) &&
        l.specId === specId &&
        columns.includes(l.column) &&
        l.targetId === row.id &&
        l.planId === planId &&
        (!planId || plans.some((p) => p.id === planId)),
    );
  const direct = (row) => row?.specIds?.includes(specId);
  // 同じ変更を多数の試験が参照しても、版の照合では一度だけ集計する。
  const evidence = new Set();
  const targets = [];
  const found = [
    ...new Set(
      diff.changes.flatMap(
        (c) => c.text.match(/[a-zA-Z_][\w-]{2,}|[一-龠]{2,}|[ァ-ヶー]{3,}/gu) ?? [],
      ),
    ),
  ];
  const tokens = found.slice(0, words);
  function add(row, kind, reason, certainty, location = '', basis = []) {
    const key = hash([revision, specId, row.id]);
    evidence.add(row).add(records.get(row.id));
    for (const source of basis) if (source) evidence.add(source);
    const existing = tasks.find((t) => t.specChange?.key === key);
    targets.push({
      id: row.id,
      title: row.title,
      kind,
      location,
      reason,
      certainty,
      existing: existing?.id,
      key,
    });
  }
  function match(row, text) {
    const token = tokens.find((word) => text.includes(word));
    if (token) return '変更行の語「' + token + '」が一致';
    const link = project.links.find(
      (l) =>
        live(project, l) &&
        l.relation &&
        ((l.fromId === specId && l.toId === row.id) || (l.toId === specId && l.fromId === row.id)),
    );
    if (link) return '関連 ' + link.relation;
  }
  for (const doc of docs) {
    if (!['DESIGN', 'FLOW', 'SEQ', 'CLASS'].includes(doc.type)) continue;
    const reason = direct(doc)
      ? '出典仕様 ' + specId
      : manual(doc, doc.type === 'DESIGN' ? ['basic', 'detail'] : ['detail'])
        ? '手動対応'
        : match(doc, doc.title + ' ' + doc.content);
    if (reason) add(doc, '設計', reason, direct(doc) ? '確定' : '推定');
  }
  const designs = new Set(targets.map((t) => t.id));
  const changes = new Map();
  for (const change of records.values()) {
    if (!change.id.startsWith('CHANGE-')) continue;
    const task = byTask.get(change.taskId);
    const planId = task?.planId ?? change.planId ?? '';
    if (task && change.planId && change.planId !== task.planId) continue;
    const approved = (change.approvals ?? [])
      .filter((a) => a.changeId === change.id && live(project, a))
      .flatMap((a) => a.blocks ?? []);
    const replaced = change.status === 'superseded';
    if (replaced && !approved.length) continue;
    if (!replaced) changes.set(change.id, { change, planId });
    // 再提案で失効した残差分は参照せず、既に反映した部分だけを履歴に残す。
    const blocks = replaced ? approved : [...approved, ...(change.blocks ?? [])];
    const locations = [
      ...new Set(
        blocks.filter((b) => b.file).map((b) => [b.file, b.range].filter(Boolean).join(' ')),
      ),
    ];
    const reason = direct(change)
      ? '変更の仕様ID ' + specId
      : direct(task)
        ? '関連タスク ' + task.id
        : manual(change, ['implementation'], planId)
          ? '手動対応'
          : task && manual(task, ['implementation'], planId)
            ? '手動対応 ' + task.id
            : match(change, [change.title, ...locations].join(' '));
    if (reason)
      add(
        change,
        'コード',
        reason +
          ' ・ ' +
          (replaced ? '再提案前の反映記録' : change.status === 'applied' ? '反映記録' : '変更案'),
        !locations.length ? '未確認' : direct(change) ? '確定' : '推定',
        locations.join('、') || '位置情報なし',
        [task],
      );
  }
  // 保存済みの分析には未許可のパスも含まれる。MCP と相談には出さない。
  if (local) {
    const covered = new Set([...changes.values()].map(({ change }) => change.taskId));
    for (const task of tasks) {
      if (covered.has(task.id) || (!direct(task) && !manual(task, ['implementation'], task.planId)))
        continue;
      const impact = project.impacts?.[task.id];
      if (!live(project, impact) || impact.root !== project.directory || !impact.direct?.length)
        continue;
      const files = impact.direct.map((item) => item.file).join('、');
      add(task, 'コード', 'タスクの保存済み分析 ' + impact.id + ' ・ 反映は未確認', '推定', files, [
        impact,
      ]);
    }
  }
  const code = new Set(targets.filter((t) => t.kind === 'コード').map((t) => t.id));
  for (const test of (project.testCases ?? []).filter(valid)) {
    const entry = changes.get(test.changeId);
    const design = docs.find((d) => d.id === test.designId && d.type === 'DESIGN');
    const linked = direct(test) && direct(entry?.change) && direct(design);
    const reason = linked
      ? '試験・設計・変更に共通する仕様ID'
      : entry && design && manual(test, ['test'], entry.planId)
        ? '手動対応'
        : code.has(test.changeId) || designs.has(test.designId)
          ? '関連する設計・変更'
          : direct(test)
            ? '試験の仕様IDのみ'
            : match(test, [test.title, test.expected].join(' '));
    if (reason)
      add(
        test,
        'テスト',
        reason,
        !entry || !design ? '未確認' : linked ? '確定' : '推定',
        [test.changeId, test.designId].join(' ・ '),
        [entry?.change, design],
      );
  }
  for (const run of (project.inspections ?? []).filter(valid)) {
    const target = records.get(run.targetId);
    const planId = changes.get(run.targetId)?.planId ?? target?.planId ?? '';
    if (!target || !['review', 'test'].includes(run.purpose)) continue;
    const reason = direct(run)
      ? '観点表の実施記録'
      : run.purpose === 'review' && manual(run, ['review'], planId)
        ? '手動対応'
        : code.has(target.id) || designs.has(target.id)
          ? '関連対象'
          : null;
    if (reason)
      add(run, run.purpose === 'review' ? 'レビュー' : 'テスト', reason, '推定', target.id, [
        target,
      ]);
  }
  const missing = ['設計', 'コード', 'テスト'].filter(
    (kind) => !targets.some((t) => t.kind === kind),
  );
  const available = plans.filter(direct);
  const version = hash([
    project.id,
    base ? [revision, base.digest] : previous,
    spec,
    available,
    targets,
    [...evidence],
    project.traceLinks,
    settingsRevision(project),
  ]);
  return {
    ...(base ? fullDifference(base.content, spec.content) : diff),
    targets,
    missing,
    version,
    plans: available.map(({ id, title }) => ({ id, title })),
    revision,
    // 語句で探す対象を一部からしか探していないことを、画面に示す。
    ...(local && {
      limits: [
        rest && '先頭' + searched.rows + '行',
        diff.changes.some((c) => c.truncated) && '各行の先頭' + searched.width + '文字',
        found.length > words && '先頭' + words + '語',
      ].filter(Boolean),
    }),
  };
}

export function summary(result) {
  return [
    '確定は仕様との関連を示します。修正の要否・現在の動作は未確認です。',
    ...result.changes.map((c) => c.side + c.line + '行 ' + c.text),
    ...(result.partial ? ['一部省略または変更区間で表示'] : []),
    ...result.targets.map((t) =>
      [t.kind, t.certainty, t.id, t.title, t.location, t.reason].join(' '),
    ),
    ...result.missing.map((k) => k + ' 未確認　対応する証跡なし'),
  ];
}
