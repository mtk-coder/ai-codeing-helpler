import { proposalTool } from '../testing/proposals.mjs';
import { umlTool } from '../design/uml.mjs';
import { fingerprint, ensure } from '../../core/chat-plan.mjs';
import { checkChanges } from '../../core/ai-rules.mjs';
import { detect } from '../testing/detect.mjs';
import { runChecks, runnerCurrent, validateRunner } from '../testing/runner.mjs';
import { languageFor, validateTest } from '../testing/candidate.mjs';
import { checkFunction, edited } from './ai-result.mjs';

const definitions = [
  [
    'get_task',
    '作業タスクを確認',
    '送信前に案件内のタスク ID、名称と説明を取得し、対象を照合',
    '保存処理を追加',
  ],
  [
    'get_scope',
    '変更範囲を確認',
    '送信前に分析済みの対象から許可パス、禁止パス、行数と件数上限を確認',
    'note.txt のみ、10行以内',
  ],
  [
    'search_design',
    '関連する設計を検索',
    '送信前にタスクの仕様 ID から設計本文を行単位で抽出',
    '保存設計 / 入力 / 3行目',
    '設計あり',
  ],
  [
    'search_spec',
    '仕様と実装観点を検索',
    '送信前にタスクの仕様本文と、タスク・工程・案件既定の順で解決した観点を抽出',
    '保存仕様 / 2行目、必須入力',
  ],
  [
    'get_rules',
    '適用規約を取得',
    '送信前に選択した案件内の規約 ID を本文と照合し行単位で抽出',
    '命名規約 / 4行目',
  ],
  [
    'analyze_impact',
    '変更の影響を分析',
    '分析時に選択ファイルの依存・呼出を調べ、生成時には保存済みの直接対象との対応を確認',
    '直接1件、リスク中',
  ],
  [
    'compare_design',
    '差分と設計を照合',
    '生成時に各変更箇所と設計の全根拠の条件・処理順を比較し、根拠の欠落や不一致で停止',
    '保存順が逆。検証後に移動',
    '設計あり',
    true,
  ],
  [
    'compare_spec',
    '差分と仕様・観点を照合',
    '生成時に変更箇所ごとに仕様の全根拠・選択した観点と動作を比較し、不一致や不明点で停止',
    '空欄でも保存。必須判定を追加',
    null,
    true,
  ],
  [
    'check_scope',
    '許可外の変更を検出',
    'Gitのステージ・作業ファイルと元の行を照合。対象外・禁止・重複を拒否。関数指定時は最上位のJavaScript・TypeScript・Python関数1個の本文外を固定し、入れ子や解析不能は停止',
    '未許可パスで停止',
  ],
  [
    'check_rules',
    '規約違反を検出',
    '生成時に追加と削除の合計・ファイル数を上限と比較し、全規約の根拠の欠落や不一致も拒否',
    '上限10行に対し12行',
    null,
    true,
  ],
  [
    'check_consistency',
    '依頼と根拠の矛盾を検出',
    '生成前に依頼と仕様・設計・観点・規約を比較し、矛盾・曖昧・不足なら利用者の修正と再照合まで停止',
    '空欄許可が仕様と矛盾。必須に変更',
    null,
    true,
  ],
  [
    'run_tests',
    '許可済みのテストを実施',
    '生成後と承認直前に、案件で明示許可した Docker 内でビルド・静的解析・テストを実行。旧定義は対象タスクの関数をメモリー内で検査。未対応・環境不足は未実施、失敗とともに反映を停止',
    'JavaScript は double に input 3 で 6、TypeScript の number と Python の整数は diff に args [7,3] で 4 を期待。args は0〜16個、input の配列は1引数。後者2言語は加減乗算のみ。TypeScript の宣言ファイル（.d.ts、.d.mts、.d.cts、.d.css.ts 等）は対象外',
    '許可定義あり',
  ],
];
const string = { type: 'string' };
const schema = (properties) => ({
  type: 'object',
  properties,
  additionalProperties: false,
  required: Object.keys(properties),
});
const toolSchemas = (name) => ({
  inputSchema: schema({ projectId: string, taskId: string, resultId: string }),
  outputSchema: schema({
    name: { const: name, type: 'string' },
    status: { type: 'string', enum: ['passed', 'failed', 'skipped'] },
    details: { type: 'array', items: string },
  }),
});
export const catalog = definitions.map(([name, description, steps, example, condition, ai]) => ({
  name,
  description,
  requirement: condition ? '条件付き必須（' + condition + '）' : '必須',
  detail:
    steps +
    '。例　' +
    example +
    '。' +
    (ai
      ? '確認後の外部送信で AI が意味を比較し、プログラムが応答形式と判定を検証。'
      : 'プログラムで処理。単独の外部送信なし。') +
    '作業ファイルの変更なし。' +
    (name === 'run_tests' ? 'Docker は案件で許可したコマンドのみ。' : 'テスト実行なし。') +
    (['get_task', 'get_rules', 'search_spec', 'search_design', 'get_scope'].includes(name)
      ? '実装依頼の送信内容に含まれる情報は、画面で確認し送信したときだけ AI に渡します。'
      : '') +
    'オフ時は' +
    (condition ? condition + 'のときだけ' : '') +
    '実装依頼と反映を停止。',
  ...toolSchemas(name),
}));
const nextTool = 'suggest_next_task';
catalog.push({
  name: nextTool,
  description: '次の作業を提案',
  requirement: '任意',
  detail:
    '同一計画内の依存が完了した作業中・未着手の順に候補と理由を表示。例　作業中・先行タスクなし。自動着手・変更・テスト実行なし。質問・相談でタスク取得もオンのとき、選択・確認した場合だけ AI に送信します。オフ時は提案と添付を停止します。実装の必須検査には影響しません。',
  ...toolSchemas(nextTool),
});
export const specTool = 'analyze_spec_change';
export const specSources = ['get_task', 'search_spec', 'search_design', 'get_files'];
// 任意の照会は設定・相談の版だけを進め、実装検査の証跡を維持する。
catalog.push({
  name: specTool,
  description: '仕様改訂の影響を分析',
  requirement: '任意',
  detail:
    '直前と現行の保存本文を比較し、案件の設計・変更位置・試験記録を照合します。例　変更行と関連設計のID。プログラムで処理し、ファイル変更・テスト実行なし。仕様・設計・タスク・ファイルの参照が必要です。相談では選択と送信確認後だけ差分と根拠をAIへ送ります。オフ時は分析・修正タスク作成・分析の添付を停止します。',
  inputSchema: schema({ projectId: string, taskId: string, resultId: string }),
  outputSchema: schema({
    name: { const: 'analyze_spec_change', type: 'string' },
    status: { type: 'string', enum: ['passed', 'skipped'] },
    details: { type: 'array', items: string },
  }),
});
// 情報源の許可を検査 Tool の実行権限と分ける。
const traceTool = 'check_traceability';
export const traceSources = ['get_task', 'search_spec', 'search_design', 'get_files'];
catalog.push({
  ...toolSchemas(traceTool),
  name: traceTool,
  description: '要件の対応を確認',
  requirement: '任意',
  detail:
    '作業タスクの計画と仕様について工程別の状態を集計。例　テスト 未実施1件。読取専用でテスト実行なし。相談で明示選択・確認した場合だけ件数を送信。タスク・仕様・設計・ファイルの許可も必要。オフ時は相談への添付と MCP・HTTP 呼出を停止。',
});
// 任意の照会と候補生成の変更で実装検査の証跡を失効させない。
export const settingsRevision = (p) =>
  (p.toolSettings?.revision ?? 0) + (p.specToolRevision ?? 0) + (p.traceToolRevision ?? 0) + (p.proposalToolRevision ?? 0) + (p.umlToolRevision ?? 0) + (p.conflictToolRevision ?? 0) + (p.nextToolRevision ?? 0);
catalog.push({
  name: 'check_phase_gate',
  description: '工程完了を確認',
  requirement: '任意',
  detail:
    '作業案件の保存済み資料・タスク・変更案・検査履歴から工程別の状態と確認先を表示。例　古い結果は再検査。承認・変更・検査実行なし。相談で選び送信したときだけ状態と件数をAIに渡します。相談への添付と MCP・HTTP の結果に非機能要件は含みません。タスク画面の工程確認で確認してください。オフ時は確認と添付を停止。実装の必須検査には影響しません。',
  ...toolSchemas('check_phase_gate'),
});
// 実装の必須判定と画面の送信可否で同じ任意 Tool 一覧を使う。
export const optionalTools = catalog
  .filter((tool) => tool.requirement === '任意')
  .map((tool) => tool.name);
// 情報源の許可を検査 Tool の実行権限と分ける。
export const sourceSwitches = [
  [
    'get_files',
    'ファイルのパスと本文',
    '相談と実装依頼で個別に添付した追跡ファイル、実装では分析後に選んだ許可ファイル（未選択なら保護対象を除く全追跡ファイル）を対象に、通常ファイル・サイズ・秘密・版を検査します。例　note.txt の本文。',
  ],
  [
    'get_template',
    '指示の雛形',
    '実装依頼の作成時に選択した雛形の本文を指示に加えます。例　日本語で説明する。',
  ],
  [
    'get_viewpoints',
    '観点表',
    '実装依頼でタスク・工程・既定の順に解決した実装観点を仕様と併せて照合します。相談と実装依頼で個別に選んだ観点表も添付できます。例　空欄を検証する。',
  ],
  [
    'get_history',
    '前案から送る文脈',
    '追加指示を選んだ場合だけ、画面で編集した前案の理由を新しい指示に加えます。例　表示を短縮した。会話全体や過去の差分は送りません。',
  ],
].map(([name, description, detail]) => ({
  name,
  description,
  requirement: name === 'get_history' ? '追加指示のみ' : '実装必須',
  detail:
    detail +
    'プログラムが対象を確認し、送信操作後だけ AI に渡します。ファイル変更・テスト実行なし。オフ時は' +
    (name === 'get_history' ? '前案を使う追加指示を停止します。' : '実装依頼を停止します。') +
    (name === 'get_files' ? '相談でファイルを添付できません。' : ''),
}));
// 矛盾の修正案の作成。照合そのものや手入力での修正には影響しない。
export const conflictTool = {
  name: 'propose_conflict_fix',
  description: '矛盾の修正案を作成',
  requirement: '矛盾の修正のみ',
  detail:
    '意味照合で見つかった矛盾のうち、選んだものの修正案を AI に作らせます。渡すのは、矛盾の説明と引用、選んだ直し方、直す対象（指示・仕様書・設計書・規約・観点表）の本文だけです。例　仕様書の1行を指示に合わせて書き換える案。送信内容を確認して承認したときだけ、接続済みのAIに渡します。仕様書は search_spec、設計書は search_design、規約は get_rules、観点表は get_viewpoints、コードの引用は get_files がオンのときだけ使います。プログラムが対象外の変更と、箇所を特定できない変更を拒否します。案は差分を確認し、チェックした分だけ反映します。テスト実行なし。オフ時は AI による作成だけを停止し、選択肢と手入力での修正、意味照合と実装依頼には影響しません。',
};
sourceSwitches.push(proposalTool, umlTool, conflictTool);
// 以前は提案のオフも検査設定に保存した。その証跡を維持するため旧記録を残し、個別の状態を優先する。
const nextDisabled = (project) =>
  project.nextToolDisabled ?? Boolean(project.toolSettings?.disabled.includes(nextTool));
export const enabled = (project, name) =>
  name === nextTool ? !nextDisabled(project) :
  !(name === traceTool && project.traceToolDisabled) &&
  !(name === specTool && project.specToolDisabled) &&
  !(name === proposalTool.name && project.proposalToolDisabled) &&
  !(name === umlTool.name && project.umlToolDisabled) &&
  !(name === conflictTool.name && project.conflictToolDisabled) &&
  !project.toolSettings?.disabled.includes(name);
export function disabledTools(project) {
  return [
    ...new Set([
      ...(project.toolSettings?.disabled ?? []).filter((name) => name !== nextTool),
      ...(nextDisabled(project) ? [nextTool] : []),
      ...(project.specToolDisabled ? [specTool] : []),
      ...(project.traceToolDisabled ? [traceTool] : []),
      ...(project.proposalToolDisabled ? [proposalTool.name] : []),
      ...(project.umlToolDisabled ? [umlTool.name] : []),
      ...(project.conflictToolDisabled ? [conflictTool.name] : []),
    ]),
  ];
}
export const specAllowed = (project) =>
  [specTool, ...specSources].every((name) => enabled(project, name));
// 修正タスクは対象名と ID を含むので、タスク経由でも出典の許可を守る。
export function taskSourcesAllowed(project, taskId) {
  return (
    !project.tasks?.find((t) => t.id === taskId)?.specChange ||
    specSources.every((name) => enabled(project, name))
  );
}
export function requireTool(project, name) {
  if (!enabled(project, name))
    throw new Error(name + ' がオフです。設定 → Tool設定で有効にしてください。');
}
export const testsFor = (project, id) =>
  (project.toolSettings?.tests ?? []).filter((t) => t.taskId === id);
export function requireAvailable(project, task) {
  if (!taskSourcesAllowed(project, task.id))
    throw new Error('修正タスクの出典をTool設定で許可してください。');
  const design = project.documents?.some(
    (d) =>
      d.type === 'DESIGN' &&
      (d.specIds ?? d.sourceIds ?? []).some((id) => task.specIds?.includes(id)),
  );
  return requiredTools(project, { taskId: task.id, evidence: design ? [{ kind: 'design' }] : [] });
}
export function requiredTools(project, snapshot) {
  for (const key of ['get_files', 'get_template', 'get_viewpoints']) requireTool(project, key);
  return catalog
    .filter(({ name }) => {
      if (optionalTools.includes(name)) return false;
      if (name === 'run_tests')
        return project.toolSettings?.runner || testsFor(project, snapshot.taskId).length;
      if (name.endsWith('_design')) return snapshot.evidence.some((e) => e.kind === 'design');
      return true;
    })
    .map(({ name }) => {
      requireTool(project, name);
      return name;
    });
}

export function settings(db, body) {
  const project = db.projects.find((p) => p.id === db.activeProjectId);
  if (!project) throw new Error('案件を選択してください。');
  const current = project.toolSettings ?? { revision: 0, disabled: [], tests: [] };
  const detection = detect(project.directory);
  if (body !== undefined) {
    const { projectId, selectionRevision, revision, disabled, tests = current.tests } = body;
    if (
      project.id !== projectId ||
      selectionRevision !== db.selectionRevision ||
      revision !== settingsRevision(project)
    )
      throw new Error('案件または設定が変更されました。再読込してください。');
    if (
      !Array.isArray(disabled) ||
      new Set(disabled).size !== disabled.length ||
      !disabled.every((n) => [...catalog, ...sourceSwitches].some((t) => t.name === n)) ||
      !Array.isArray(tests) ||
      tests.length > 25 ||
      tests.some(
        (t) =>
          !t ||
          !project.tasks?.some((task) => task.id === t.taskId) ||
          typeof t.path !== 'string' ||
          t.path.length > 256,
      )
    )
      throw new Error('Tool とテスト定義を確認してください。');
    for (const t of tests) {
      validateTest(t);
      if (
        tests.some(
          (other) =>
            other.taskId === t.taskId &&
            other.path === t.path &&
            languageFor(other) !== languageFor(t),
        )
      )
        throw new Error('同じタスク・ファイルの言語を統一してください。');
      checkChanges({ allowedPaths: [t.path], deniedPaths: [], maxFiles: 1, maxLines: 1 }, [
        { path: t.path, added: 0, removed: 0 },
      ]);
    }
    const runner = body.runner === undefined ? current.runner : body.runner;
    if (runner != null) {
      validateRunner(runner);
      if (tests.length) throw new Error('Docker 移行時は旧定義を [] に変更してください。');
      if (runner.approved && fingerprint([runner]) !== fingerprint([current.runner])) {
        if (body.confirmRunner !== true || runner.detection !== detection.revision)
          throw new Error('再検出して内容を確認し、実行を明示許可してください。');
      }
    }
    const checks = disabled.filter((name) => name !== specTool && name !== traceTool && name !== proposalTool.name && name !== umlTool.name && name !== conflictTool.name && name !== nextTool);
    if (disabled.includes(specTool) !== Boolean(project.specToolDisabled)) {
      project.specToolDisabled = disabled.includes(specTool);
      project.specToolRevision = (project.specToolRevision ?? 0) + 1;
    }
    if (disabled.includes(proposalTool.name) !== Boolean(project.proposalToolDisabled)) {
      project.proposalToolDisabled = disabled.includes(proposalTool.name);
      project.proposalToolRevision = (project.proposalToolRevision ?? 0) + 1;
    }
    if (disabled.includes(umlTool.name) !== Boolean(project.umlToolDisabled)) {
      project.umlToolDisabled = disabled.includes(umlTool.name);
      project.umlToolRevision = (project.umlToolRevision ?? 0) + 1;
    }
    if (disabled.includes(conflictTool.name) !== Boolean(project.conflictToolDisabled)) {
      project.conflictToolDisabled = disabled.includes(conflictTool.name);
      project.conflictToolRevision = (project.conflictToolRevision ?? 0) + 1;
    }
    if (disabled.includes(traceTool) !== Boolean(project.traceToolDisabled)) {
      project.traceToolDisabled = disabled.includes(traceTool);
      project.traceToolRevision = (project.traceToolRevision ?? 0) + 1;
    }
    const nextOff = disabled.includes(nextTool);
    if (nextOff !== nextDisabled(project))
      project.nextToolRevision = (project.nextToolRevision ?? 0) + 1;
    // 検査設定を書き直すと旧記録が消えるので、保存のたびに個別の状態へ移す。
    project.nextToolDisabled = nextOff;
    const currentChecks = current.disabled.filter((name) => name !== nextTool);
    if (
      fingerprint([checks, tests, runner]) !==
      fingerprint([currentChecks, current.tests, current.runner])
    )
      project.toolSettings = {
        revision: current.revision + 1,
        disabled: checks,
        tests,
        ...(runner ? { runner } : {}),
      };
  }
  return {
    projectId: project.id,
    name: project.name,
    selectionRevision: db.selectionRevision,
    tools: catalog,
    detection,
    sourceSwitches,
    ...(project.toolSettings ?? current),
    revision: settingsRevision(project),
    disabled: disabledTools(project),
  };
}

// 候補を実ディスクに展開しない。厳密に一致した既存ファイルの編集だけを再生する。
function isolate(row, files, policy, tests) {
  const sections = JSON.parse(row.text).patch.split(/(?=^diff --git )/m);
  const after = new Map(),
    changes = [];
  for (const section of sections) {
    const file = files.find((f) =>
      section.startsWith('diff --git a/' + f.path + ' b/' + f.path + '\n'),
    );
    ensure(file && !after.has(file.path) && row.targetPaths.includes(file.path));
    const text = edited(file.text, section, file.path, file.newFile);
    ensure(text !== file.text);
    checkFunction(
      file.text,
      text,
      row.chatBlocks.filter((b) => b.path === file.path).map((b) => b.functionName),
      file.path,
      tests,
    );
    after.set(file.path, text);
    const lines = section.slice(section.indexOf('\n@@ ')).split('\n');
    changes.push({
      path: file.path,
      added: lines.filter((l) => l.startsWith('+')).length,
      removed: lines.filter((l) => l.startsWith('-')).length,
    });
  }
  checkChanges(
    { ...policy, maxLines: Number.MAX_SAFE_INTEGER, maxFiles: Number.MAX_SAFE_INTEGER },
    changes,
  );
  return { after, changes };
}
function stages(project, review, row) {
  const names = requiredTools(project, review.snapshot);
  return row === review
    ? names.filter(
        (n) =>
          !['check_scope', 'check_rules', 'compare_design', 'compare_spec', 'run_tests'].includes(
            n,
          ),
      )
    : names;
}
export function report(project, review, row, files, requested) {
  const { snapshot, comparison } = review;
  const names = stages(project, review, row).filter((name) => !requested || name === requested);
  const task = project.tasks.find((t) => t.id === row.taskId);
  const instruction = project.aiRules.instructions.find((i) => i.id === row.instructionId);
  const { policy } = instruction;
  const impact = { ...project.impacts[task.id], ...row.candidateImpact };
  const whole = row.targetScope === 'all' && row === review;
  const data = new Map();
  let basis;
  function add(name, details, ok = true) {
    if (names.includes(name)) data.set(name, { name, status: ok ? 'passed' : 'failed', details });
  }
  add('get_task', [task.title, task.description].filter(Boolean));
  add('get_scope', [
    ...(whole ? ['すべてのファイル ' + row.targetPaths.length + '件'] : row.targetPaths),
    ...(policy.allowNewFiles ? ['新規ファイルの追加を許可'] : []),
    '上限 ' + policy.maxFiles + '件 / ' + policy.maxLines + '行',
    '禁止 ' + policy.deniedPaths.length + '件',
  ]);
  for (const [name, kinds] of [
    ['search_design', ['design']],
    ['search_spec', ['spec', 'viewpoint']],
    ['get_rules', ['rule']],
  ]) {
    const lines = snapshot.evidence
      .filter((e) => kinds.includes(e.kind))
      .map((e) => e.location + '　' + e.excerpt);
    add(name, lines, lines.length > 0);
  }
  add(
    'analyze_impact',
    [
      (whole ? '全ファイル ' + row.targetPaths.length : '直接 ' + impact.direct.length) +
        '件 / ' +
        (impact.risk ?? 'リスク未算定'),
    ],
    whole ||
      row.targetPaths.every((path) =>
        impact.direct.some(
          (d) => d.file === path && Boolean(d.newFile) === Boolean(row.newPaths?.includes(path)),
        ),
      ),
  );
  add(
    'check_consistency',
    comparison.status === 'clear'
      ? comparison.candidates.map((c) => c.reason)
      : comparison.findings.map((f) =>
          [f.part, ...f.evidenceIds, f.impact, f.question, f.resolution].join('　'),
        ),
    comparison.status === 'clear',
  );
  if (
    row !== review &&
    (!requested ||
      ['check_scope', 'check_rules', 'compare_spec', 'compare_design', 'run_tests'].includes(
        requested,
      ))
  ) {
    let isolated;
    try {
      isolated = isolate(row, files, policy, testsFor(project, task.id));
      add(
        'check_scope',
        isolated.changes.map((c) => c.path + ' +' + c.added + ' -' + c.removed),
      );
    } catch {
      add('check_scope', ['許可範囲・関数本文・元の行・差分形式を確認してください。'], false);
    }
    for (const [name, kinds] of [
      ['compare_spec', ['spec', 'viewpoint']],
      ['compare_design', ['design']],
      ['check_rules', ['rule']],
    ]) {
      if (!names.includes(name)) continue;
      const details = [];
      let ok = true;
      for (const b of row.chatBlocks) {
        for (const kind of kinds) {
          const index = b.evidenceIds.findIndex((id) =>
            snapshot.evidence.some((e) => e.id === id && e.kind === kind),
          );
          if (index < 0) ok = false;
        }
        b.evidenceIds.forEach((id, i) => {
          const e = snapshot.evidence.find((e) => e.id === id);
          if (kinds.includes(e.kind)) {
            const check = b.checks[i];
            ok &&= check.ok;
            details.push(
              b.path +
                ' #' +
                (b.hunkIndex + 1) +
                ' / ' +
                e.location +
                '　' +
                (check.ok ? '一致　' + b.reason : check.difference) +
                '　修正案 ' +
                check.fix,
            );
          }
        });
      }
      if (name === 'check_rules') {
        try {
          const counts = checkChanges(policy, isolated.changes);
          details.push(counts.files + '件 / ' + counts.lines + '行');
        } catch {
          ok = false;
          details.push('範囲または上限を確認してください。');
        }
      }
      add(name, details, ok && details.length > 0);
    }
    if (names.includes('run_tests')) {
      let candidate = isolated?.after;
      if (candidate && project.toolSettings?.runner) {
        try {
          checkChanges(policy, isolated.changes);
          candidate = new Map(
            files
              .filter((f) => !f.newFile || candidate.has(f.path))
              .map((f) => [f.path, candidate.get(f.path) ?? f.text]),
          );
        } catch {
          candidate = undefined;
        }
      }
      const checks = runChecks(project, testsFor(project, task.id), candidate);
      basis = checks.basis;
      data.set('run_tests', checks.result);
    }
  }
  const results = [...data.values()];
  return {
    results,
    passed: names.every((n) => data.get(n)?.status === 'passed'),
    ...(basis ? { basis } : {}),
    version: reportVersion(project, review, row, results, basis),
  };
}
function reportVersion(project, review, row, results, basis) {
  return fingerprint([
    5,
    ...(basis ? [basis] : []),
    review.snapshot.version,
    review.comparisonHash,
    row.projectId,
    row.taskId,
    row.resultId,
    row.targetVersion,
    row.targetPaths,
    project.aiRules.instructions.find((i) => i.id === row.instructionId),
    project.impacts[row.taskId],
    row.text,
    row.chatBlocks,
    project.toolSettings,
    results,
  ]);
}
export function verifyReport(project, review, row, requirePass = true) {
  const { results, version, passed, basis } = row.toolReport;
  if (row !== review && project.toolSettings?.runner && (passed || basis))
    ensure(runnerCurrent(project, row.targetPaths, basis));
  ensure(
    (!requirePass || passed === true) &&
      version === reportVersion(project, review, row, results, basis),
  );
  ensure(
    project.aiResults.findLast((r) => r.taskId === row.taskId && r.chatStage === 'compare') ===
      review,
  );
  if (!requirePass) return;
  const names = stages(project, review, row);
  ensure(
    results.length === names.length &&
      names.every((n) => results.some((r) => r.name === n && r.status === 'passed')),
  );
}
