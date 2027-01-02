import { once } from 'node:events';
import { fixture } from '../../../helpers/ai-provider.mjs';
import { server } from '../../../../app/server/web.mjs';
import { updateProjects, readProjects } from '../../../../app/storage/projects.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../../../../app/core/patch.mjs';
import { gateSummary, gateTool, phaseGate } from '../../../../app/services/tasks/phase-gate.mjs';
import { editNonfunctional } from '../../../../app/services/design/nonfunctional.mjs';
import { fingerprint, selectionConditions } from '../../../../app/services/testing/current.mjs';
import { handle } from '../../../../app/server/tasks.mjs';
import { handle as testing } from '../../../../app/server/testing.mjs';
import { applyInspection, overview } from '../../../../app/services/inspection/checklists.mjs';
import {
  checkOverview,
  confirmSpecs,
  specVersion,
} from '../../../../app/services/design/spec-checks.mjs';
import { checkSignoffs } from '../../../../app/services/projects/signoffs.mjs';
import * as trace from '../../../../app/core/trace.mjs';

// 現在の仕様の版で設計書を確認した記録を作る。
function checked(project) {
  const specs = project.documents.filter((d) => d.type === 'SPEC');
  project.designChecks = Object.fromEntries(
    project.documents
      .filter((d) => d.type === 'DESIGN')
      .map((d) => [
        d.id,
        {
          projectId: project.id,
          specs: Object.fromEntries(specs.map((s) => [s.id, { version: specVersion(s) }])),
        },
      ]),
  );
}
const phase = (project, name) => phaseGate(project).find((p) => p.phase === name);

function sample() {
  const specIds = ['SPEC-a'];
  const documents = [
    { id: 'SPEC-a', type: 'SPEC', content: '秘密の本文' },
    { id: 'DESIGN-a', type: 'DESIGN', specIds, content: '設計本文' },
  ];
  const plans = [{ id: 'PLAN-a', specIds, sourceIds: ['DESIGN-a'], steps: [{ id: 'STEP-a' }] }];
  const tasks = [
    { id: 'TASK-a', stepId: 'STEP-a', planId: 'PLAN-a', status: 'done', dependsOn: [] },
  ];
  const patch = 'synthetic';
  const change = {
    id: 'CHANGE-a',
    taskId: 'TASK-a',
    specIds,
    status: 'applied',
    patch,
    digest: digest(patch),
    approvals: [{ changeId: 'CHANGE-a', digest: digest(patch) }],
  };
  const table = { id: 'TABLE-a', items: ['secretLog'] };
  const item = { id: 'ITEM-a', text: '入力' };
  const project = {
    id: 'P',
    documents,
    plans,
    tasks,
    records: [change, ...documents, ...tasks, ...plans],
    links: [],
    checklists: [
      { id: 'CL-a', items: [item], purpose: 'review' },
      { id: 'CL-sec', items: [item], purpose: 'security' },
    ],
    inspections: [
      ['INSPECTION-a', 'CL-a', 'review'],
      ['INSPECTION-sec', 'CL-sec', 'security'],
    ].map(([id, checklistId, purpose]) => ({
      id,
      targetId: change.id,
      checklistId,
      targetHash: digest(JSON.stringify(change)),
      purpose,
      items: [{ ...item, status: 'pass' }],
    })),
    security: {
      tables: [table],
      results: [
        {
          id: 'SEC-a',
          changeId: change.id,
          changeDigest: change.digest,
          specIds,
          table,
          findings: [],
        },
      ],
    },
  };
  project.testCases = [
    {
      id: 'TEST-a',
      changeId: change.id,
      designId: 'DESIGN-a',
      specIds,
      sourceHash: fingerprint(project, change, 'DESIGN-a'),
      runs: [{ id: 'RUN-a', status: 'passed' }],
      status: 'passed',
    },
  ];
  checked(project);
  return project;
}
test('全工程の根拠を照合し案件を変更せず、集計に本文と識別子を含めない', () => {
  const project = sample();
  const before = structuredClone(project);
  assert.equal(gateTool(project).status, 'passed');
  assert.doesNotMatch(gateSummary(project), /秘密|TASK-|CHANGE-|RUN-/);
  assert.deepEqual(project, before);
  project.inspections[0].items[0].status = 'fail';
  project.security.results[0].findings.push({});
  project.testCases[0].runs.push({ id: 'RUN-b', status: 'failed' });
  project.testCases[0].status = 'failed';
  assert.equal(gateTool(project).status, 'failed');
  assert.equal(phaseGate(project).filter((p) => p.counts.includes('失敗 1件')).length, 3);
  project.records[0].status = 'proposed';
  project.records[0].patch = 'new';
  project.records[0].digest = digest('new');
  const old = phaseGate(project).filter((p) => p.counts.some((c) => c.startsWith('古い結果')));
  assert.deepEqual(
    old.map((p) => [p.phase, p.counts[0]]),
    [
      ['レビュー', '古い結果 1件'],
      ['セキュリティ', '古い結果 2件'],
      ['テスト', '古い結果 1件'],
    ],
  );
  assert.match(gateTool(project).details.join(' '), /部分承認/);
});
test('不足、未確認、別案件、設定オフと切替を区別する', () => {
  const project = sample();
  project.testCases[0].runs = [];
  project.inspections[0].projectId = 'other';
  project.tasks[0].dependsOn = ['TASK-z'];
  const result = gateTool(project);
  assert.equal(result.status, 'skipped');
  assert.match(result.details.join(' '), /テスト 未確認/);
  assert.match(result.details.join(' '), /レビュー 不足/);
  assert.doesNotMatch(result.details.join(' '), /INSPECTION-a/);
  assert.match(result.details.join(' '), /先行タスク未完了/);
  const read = () =>
    handle(
      { method: 'GET', url: new URL('http://localhost/api/tasks?phaseGate=1&projectId=P') },
      { readProjects: () => db },
    );
  const db = { projects: [project], activeProjectId: 'P' };
  assert.deepEqual(read().phases, phaseGate(project));
  project.toolSettings = { disabled: ['check_phase_gate'] };
  assert.equal(read().phases, null);
  db.activeProjectId = 'other';
  assert.throws(read, /作業案件/);
});

test('以前の検査の指摘を、別のファイルの新しい検査で消さない', () => {
  const project = sample();
  const [clean] = project.security.results;
  const finding = { path: 'a.js', line: 3, item: 'secretLog' };
  const scanned = (path) => [{ path, startLine: 1, endLine: 9 }];
  const old = { ...clean, id: 'SEC-old', findings: [finding], scanned: scanned('a.js') };
  project.security.results = [old, { ...clean, scanned: scanned('b.js') }];
  assert.equal(gateTool(project).status, 'failed');
  assert.match(
    gateTool(project).details.join('\n'),
    /失敗 以前の検査：指摘候補 1件を確認 CHANGE-a SEC-old 検査履歴で確認 \/security\?view=history/,
  );
  assert.match(gateSummary(project), /セキュリティ\s失敗 1件、確認済み 2件/);
  project.security.results.push({ ...clean, id: 'SEC-new', scanned: scanned('a.js') });
  assert.equal(gateTool(project).status, 'passed');
  project.security.results = [{ ...old, scanned: undefined }, clean];
  assert.equal(gateTool(project).status, 'failed');
});

test('別案件の実行だけでは合格せず、有効な失敗を別案件の成功で消さない', () => {
  const project = sample();
  const row = project.testCases[0];
  row.runs = [{ projectId: 'OTHER', id: 'RUN-other', status: 'passed' }];
  assert.equal(gateTool(project).status, 'skipped');
  assert.doesNotMatch(gateTool(project).details.join(' '), /RUN-other/);
  row.runs.unshift({ id: 'RUN-local', status: 'failed' });
  assert.equal(gateTool(project).status, 'failed');
  assert.match(gateSummary(project), /テスト\s失敗/);
});

test('実HTTPで旧ケースと他案件の実行を除外し、選択範囲の版・設定を再照合する', async (t) => {
  const { c } = fixture(t);
  const projectId = 'PROJECT-a',
    changeId = 'CHANGE-a',
    designId = 'DESIGN-a',
    checklistId = 'CL-test',
    itemId = 'ITEM-test';
  const change = {
    id: changeId,
    title: '変更',
    taskId: 'TASK-a',
    specIds: ['SPEC-a'],
    status: 'proposed',
    patch: 'synthetic',
    digest: digest('synthetic'),
    targetPaths: ['note.txt'],
    targetVersion: 'v1',
    resultId: 'RESULT-a',
    approvals: [],
  };
  const edit = (fn) =>
    updateProjects(c, (db) => {
      fn(db.projects[0]);
    });
  edit((p) => {
    p.documents = [
      { id: designId, type: 'DESIGN', title: '設計', specIds: change.specIds, content: '初版' },
    ];
    p.records.push(
      change,
      ...p.documents,
      { id: 'SPEC-a', title: '仕様', specIds: change.specIds },
      { id: checklistId, title: '表', specIds: [] },
    );
    p.checklists = [{ id: checklistId, purpose: 'test', items: [{ id: itemId, text: '件数' }] }];
  });
  let url;
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) url = new URL(line.slice(11));
  });
  const srv = server(c, 0);
  t.after(() => srv.close());
  await once(srv, 'listening');
  async function request(path, body) {
    const response = await fetch(url.origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Origin: url.origin,
        Authorization: 'Bearer ' + url.hash.slice(1),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  const phase = async (name) =>
    (await request('tasks?phaseGate=1&projectId=' + projectId)).phases.find(
      (p) => p.phase === name,
    );
  const tests = async () => (await phase('テスト')).counts;
  const generate = async (title = '保存') =>
    (
      await request('testing/generate', {
        projectId,
        changeId,
        designId,
        selectedItems: [{ checklistId, itemId }],
        scenarios: [
          {
            itemId,
            title,
            precondition: '準備',
            steps: ['保存'],
            input: '',
            expected: 0,
            kinds: ['unit', 'integration', 'regression'],
          },
        ],
      })
    ).cases;
  const record = (row, actual) => request('testing/record', { projectId, caseId: row.id, actual });
  for (const row of await generate()) await record(row, 0);
  assert.deepEqual(await tests(), ['確認済み 3件']);
  edit((p) => {
    p.documents[0].content += ' ';
  });
  assert.deepEqual(await tests(), ['古い結果 3件']);
  const rows = await generate();
  for (const row of rows) await record(row, 0);
  assert.deepEqual(await tests(), ['確認済み 3件']);
  assert.equal(readProjects(c).projects[0].testCases.length, 6);
  edit((p) => {
    Object.assign(p.testCases.at(-1).runs[0], { projectId: 'PROJECT-b', id: 'RUN-other' });
  });
  assert.deepEqual(await tests(), ['未確認 1件', '確認済み 2件']);
  assert.doesNotMatch(JSON.stringify(await phase('テスト')), /RUN-other/);
  await record(rows[2], 1);
  for (const row of await generate('別ケース')) await record(row, 0);
  assert.deepEqual(await tests(), ['失敗 1件', '確認済み 5件']);
  const selection = async () =>
    (await phase('実装')).evidence.find((e) => e.reason.includes('選択範囲')).state;
  const target = (p) => p.records.find((r) => r.id === changeId);
  edit((p) => {
    p.toolSettings = { revision: 1, disabled: [], tests: [], runner: { version: '1' } };
    target(p).lastTest = {
      status: 'failed',
      patchDigest: digest('part'),
      targets: ['next'],
      basis: 'synthetic',
    };
  });
  assert.equal(await selection(), '未確認');
  edit((p) => {
    const r = target(p);
    r.lastTest.conditions = selectionConditions(p, r, r.lastTest);
  });
  assert.equal(await selection(), '失敗');
  edit((p) => {
    target(p).targetVersion = 'v2';
  });
  assert.equal(await selection(), '古い結果');
  edit((p) => {
    target(p).targetVersion = 'v1';
    p.toolSettings.revision++;
    p.toolSettings.runner.version = '2';
  });
  assert.equal(await selection(), '古い結果');
});

test('古いケースの置換後は全工程が合格でき、異なる条件と現行の失敗は残る', () => {
  const project = sample();
  const old = project.testCases[0];
  project.documents[1].content += ' ';
  assert.equal(gateTool(project).status, 'skipped');
  const replacement = {
    ...old,
    id: 'TEST-new',
    sourceHash: fingerprint(project, project.records[0], old.designId),
    runs: [{ id: 'RUN-new', status: 'passed' }],
  };
  project.testCases.push(replacement);
  assert.equal(gateTool(project).status, 'passed');
  project.testCases.unshift({ ...old, id: 'TEST-other', itemId: 'ITEM-other' });
  assert.equal(gateTool(project).status, 'skipped');
  project.testCases.unshift({
    ...replacement,
    id: 'TEST-failed',
    runs: [{ id: 'RUN-failed', status: 'failed' }],
    status: 'failed',
  });
  assert.equal(gateTool(project).status, 'failed');
});

test('生成候補の仕様変更を検出し、再登録後は同じ試験条件の旧版だけを除外する', () => {
  const project = sample();
  project.testCases = [];
  project.documents[0].content = '正常系：保存\n異常系：拒否\n境界値：保存';
  project.documents[1].content =
    '前提条件：表示済み\n手順：入力\n正常系入力：5\n異常系入力：11\n境界値入力：1';
  project.checklists.push({
    id: 'CL-test',
    purpose: 'test',
    items: [{ id: 'ITEM-test', text: '数量' }],
  });
  let seq = 0;
  const db = { activeProjectId: project.id, projects: [project] };
  const call = (action, body) =>
    testing(
      {
        method: 'POST',
        url: new URL('http://localhost/api/testing/' + action),
        body: { projectId: project.id, ...body },
      },
      {
        readProjects: () => db,
        updateProjects: (_, fn) => fn(db),
        createId: (prefix) => prefix + '-' + ++seq,
        upsertRecord: (p, r) => p.records.push(r),
        linkRecords: (p, l) => p.links.push(l),
      },
    );
  function register() {
    const input = {
      changeId: 'CHANGE-a',
      designId: 'DESIGN-a',
      kind: 'unit',
      specIds: ['SPEC-a'],
      selectedItems: [{ checklistId: 'CL-test', itemId: 'ITEM-test' }],
    };
    const { candidates } = call('generate_test_cases', input);
    const { cases } = call('register', {
      ...input,
      confirmed: true,
      selected: candidates.map((c) => c.proposal.key),
    });
    for (const row of cases) call('record', { caseId: row.id, actual: row.expected });
  }
  register();
  checked(project);
  assert.equal(gateTool(project).status, 'passed');
  project.documents[0].content = ' ' + project.documents[0].content;
  assert.match(gateSummary(project), /テスト\s古い結果 3件/);
  assert.match(gateSummary(project), /設計\s要再確認 1件/);
  checked(project);
  register();
  assert.equal(project.testCases.length, 6);
  assert.equal(gateTool(project).status, 'passed');
  assert.match(gateSummary(project), /テスト\s確認済み 3件/);
});

test('非機能要件の抜けを仕様の段に示し、他の工程と AI へ渡す結果は変えない', () => {
  const project = sample();
  const shared = () => [gateTool(project), gateSummary(project)];
  const spec = () => phaseGate(project).find((p) => p.phase === '仕様');
  const others = () => phaseGate(project).filter((p) => p.phase !== '仕様');
  const before = [shared(), others()];
  const link = { href: '/design?view=nonfunctional', action: '非機能要件を入力' };
  assert.deepEqual(spec().evidence.slice(1), [
    { kind: 'nonfunctional', state: '未確認', reason: '非機能要件は未入力', ids: [], ...link },
  ]);
  assert.deepEqual(spec().counts, ['未確認 1件', '確認済み 1件']);
  editNonfunctional(project, {
    revision: null,
    items: {
      availability: { decision: 'needed', target: '秘密の目標' },
      performance: { decision: 'needed' },
      security: { decision: 'undecided' },
    },
  });
  assert.deepEqual(spec().counts, ['不足 2件', '未確認 3件', '確認済み 2件']);
  assert.ok(
    spec()
      .evidence.slice(1)
      .every((row) => row.href === link.href),
  );
  assert.doesNotMatch(JSON.stringify(spec()), /秘密の目標/);
  // 保存しても、テスト・レビュー・検査の結果は古くならず、AI へ渡す集計にも加えない。
  assert.deepEqual([shared(), others()], before);
  // 対象外であることは、入力の状況が伝わらないよう、いつも同じ文で示す。
  const categories = Object.keys(project.nonfunctional.items);
  for (const row of [
    { decision: 'undecided' },
    { decision: 'needed', target: '秘密の目標' },
    { decision: 'unneeded', reason: '秘密の理由' },
    { decision: '' },
  ]) {
    editNonfunctional(project, {
      revision: project.nonfunctional.revision,
      items: Object.fromEntries(categories.map((key) => [key, row])),
    });
    assert.deepEqual([shared(), others()], before);
  }
  const notice =
    /対象外\s非機能要件、必要な資料、要件1件ごとの対応、工程の判定はこの結果に含みません。非機能要件、必要な資料、工程の判定は、タスク画面の工程確認で確認してください$/;
  assert.equal(gateTool(project).status, 'passed');
  assert.match(gateTool(project).details.at(-1), notice);
  assert.match(gateSummary(project), notice);
  assert.equal(JSON.stringify(shared()).match(/非機能/g).length, 4);
});

test('必要な資料は工程ごとに示し、一覧が空なら何も変えず、AI へ渡す結果には含めない', () => {
  const project = sample();
  const shared = () => [gateTool(project), gateSummary(project)];
  const before = [phaseGate(project), shared()];
  project.requiredMaterials = [];
  assert.deepEqual([phaseGate(project), shared()], before);
  const need = (id, phase, documentId) => ({ id, phase, title: '秘密の' + id, documentId });
  project.requiredMaterials = [
    need('NEED-1', 'requirements', 'SPEC-a'),
    need('NEED-2', 'design', 'DESIGN-gone'),
    need('NEED-3', 'build', null),
    need('NEED-4', 'test', null),
  ];
  const after = phaseGate(project);
  const added = {
    仕様: ['requiredSpec', '確認済み', '「秘密のNEED-1」：登録済み', ['NEED-1', 'SPEC-a']],
    設計: [
      'requiredDesign',
      '不足',
      '「秘密のNEED-2」：割り当てた資料が削除済み',
      ['NEED-2', 'DESIGN-gone'],
    ],
    実装計画: ['requiredPlan', '不足', '「秘密のNEED-3」：割り当てなし', ['NEED-3']],
    テスト: ['requiredTest', '不足', '「秘密のNEED-4」：割り当てなし', ['NEED-4']],
  };
  for (const [i, row] of after.entries()) {
    const extra = added[row.phase];
    const rows = [...before[0][i].evidence];
    if (extra) {
      const [kind, state, text, ids] = extra;
      const href = '/design?view=baselines&required=' + ids[0];
      const link = { href, action: '必要な資料を見る' };
      rows.push({ kind, state, reason: '必要な資料' + text, ids, ...link });
    }
    assert.deepEqual(row.evidence, rows, row.phase);
  }
  assert.deepEqual(shared(), before[1]);
  // 何も登録していない案件でも、「対象なし」や未登録の案内を置き換えない。
  const empty = { id: 'P', documents: [], records: [], links: [], tasks: [], plans: [] };
  const reasons = (p) =>
    phase({ ...empty, requiredMaterials: p }, 'テスト').evidence.map((e) => e.reason);
  assert.deepEqual(reasons(undefined), ['対象なし']);
  assert.deepEqual(reasons([need('NEED-4', 'test', null)]), [
    '対象なし',
    '必要な資料「秘密のNEED-4」：割り当てなし',
  ]);
});

test('仕様書がない案件では、非機能要件の行があっても仕様書の未登録と確認先を示す', () => {
  const project = sample();
  project.documents = [];
  const [spec, design] = phaseGate(project);
  assert.deepEqual(spec.evidence[0], {
    kind: 'spec',
    state: '不足',
    reason: '仕様書が未登録',
    ids: [],
    href: '/design?view=documents',
    action: '仕様を確認',
  });
  assert.equal(spec.evidence.length, 2);
  assert.equal(design.evidence[0].reason, '対象なし');
  assert.match(gateTool(project).details[0], /^仕様 不足 仕様書が未登録 仕様を確認/);
});

test('仕様が変わった設計書を要再確認、版の記録がない設計書を未確認と示す', () => {
  const project = sample();
  assert.deepEqual(phase(project, '設計').counts, ['確認済み 1件']);
  project.documents[0].title = '改題';
  assert.deepEqual(phase(project, '設計').counts, ['確認済み 1件']);
  project.documents[0].content += '\n追加';
  const { counts, evidence } = phase(project, '設計');
  assert.deepEqual(counts, ['要再確認 1件']);
  assert.deepEqual(evidence[0].ids, ['DESIGN-a', 'SPEC-a']);
  assert.equal(evidence[0].href, '/design?view=documents&document=DESIGN-a');
  assert.equal(gateTool(project).status, 'skipped');
  delete project.designChecks;
  assert.deepEqual(phase(project, '設計').counts, ['未確認 1件']);
  assert.match(phase(project, '設計').evidence[0].reason, /版の記録なし/);
  assert.doesNotMatch(gateSummary(project), /秘密|DESIGN-|SPEC-/);
});

test('手動対応だけの設計書と本文や索引が足りない設計書でも、仕様の変更を示す', () => {
  const project = sample();
  const design = project.documents[1];
  design.specIds = [];
  const rows = () =>
    phase(project, '設計')
      .evidence.filter((e) => e.ids[0] === design.id)
      .map((e) => [e.state, e.reason]);
  const missing = ['不足', '関連仕様なし'];
  const changed = ['要再確認', '確認後に仕様の本文が変更'];
  assert.deepEqual(rows(), [missing]);
  project.traceLinks = [{ specId: 'SPEC-a', column: 'basic', targetId: design.id, planId: '' }];
  assert.deepEqual(rows(), [missing]);
  project.documents[0].content += '\n追加';
  assert.deepEqual(rows(), [missing, changed]);
  const row = phase(project, '設計').evidence.find((e) => e.state === '要再確認');
  assert.deepEqual(row.ids, [design.id, 'SPEC-a']);
  assert.equal(row.href, '/design?view=documents&document=' + design.id);
  const { designChecks } = project;
  delete project.designChecks;
  assert.deepEqual(rows(), [missing, ['未確認', '確認した仕様の版の記録なし']]);
  project.designChecks = designChecks;
  design.content = ' ';
  assert.deepEqual(rows(), [['不足', '本文なし'], changed]);
  design.content = '本文';
  project.records = project.records.filter((r) => r.id !== design.id);
  assert.deepEqual(rows(), [['未確認', '索引を確認'], changed]);
});

// 画面と同じ操作で、観点表の作成・確認の開始・判定を記録する。signed なら判定の日時も残す。
function inspector(project, purpose, signed = false) {
  const call = (body) => applyInspection(project, body, trace);
  for (const record of project.records) record.title ??= record.id;
  const table = (title = '表') =>
    call({ action: 'create', title, purpose, items: [{ text: '観点1' }, { text: '観点2' }] });
  const start = (checklistId, targetId) =>
    call({
      action: 'select',
      purpose,
      checklistId,
      targetId,
      targetHash: overview(project).targets.find((t) => t.id === targetId).hash,
    });
  const judge = (run, ...states) => {
    for (const [i, status] of states.entries()) {
      if (!status) continue;
      const itemId = run.items[i].id;
      call({
        action: 'record',
        inspectionId: run.id,
        itemId,
        status,
        location: '1行目',
        reason: '理由',
      });
      if (signed) checkSignoffs.record({}, project, run, itemId);
    }
    return run;
  };
  const remove = (checklistId) => call({ action: 'delete', checklistId });
  return { table, start, judge, remove };
}

test('設計レビューの不適合を設計に示し、直して再確認するか判定を改めると解消する', () => {
  const project = sample();
  const { table, start, judge, remove } = inspector(project, 'review');
  const rows = () =>
    phase(project, '設計').evidence.filter((e) => e.reason.startsWith('設計レビュー'));
  const states = () => rows().map((e) => e.state);
  assert.deepEqual(states(), []);
  const list = table();
  const first = judge(start(list.id, 'DESIGN-a'), 'fail', 'pass');
  assert.deepEqual(states(), ['失敗']);
  assert.equal(rows()[0].href, '/inspection?view=history&purpose=review&inspectionId=' + first.id);
  assert.equal(gateTool(project).status, 'failed');
  judge(first, 'pass');
  assert.deepEqual(states(), ['確認済み']);
  judge(first, 'fail');
  // 直しただけ、確認を始めただけでは、不適合を消さない。
  project.documents[1].content = '直した設計';
  assert.deepEqual(states(), ['古い結果']);
  assert.match(rows()[0].reason, /不適合の記録/);
  const second = start(list.id, 'DESIGN-a');
  assert.deepEqual(states(), ['失敗']);
  judge(second, 'pass');
  assert.deepEqual(states(), ['失敗']);
  judge(second, 'pass', 'pass');
  assert.deepEqual(states(), ['確認済み']);
  // 観点表を消して再確認できない不適合は、別の表の全項目適合で外す。
  const other = table('別の表');
  judge(start(other.id, 'DESIGN-a'), 'fail');
  assert.deepEqual(states(), ['確認済み', '失敗']);
  project.documents[1].content = '再び直した設計';
  remove(other.id);
  assert.deepEqual(states(), ['古い結果', '古い結果']);
  judge(start(list.id, 'DESIGN-a'), 'pass', 'pass');
  assert.deepEqual(states(), ['確認済み']);
});

test('別案件と対象のない設計レビューの記録では、設計の判定を変えない', () => {
  const project = sample();
  const row = { id: 'INSPECTION-z', purpose: 'review', items: [{ id: 'I', status: 'fail' }] };
  const before = phase(project, '設計');
  project.inspections.push(
    { ...row, targetId: 'DESIGN-a', projectId: 'other' },
    { ...row, targetId: 'DESIGN-gone' },
    { ...row, targetId: 'DESIGN-a', purpose: 'test' },
  );
  assert.deepEqual(phase(project, '設計'), before);
  // 照合値のない旧記録は、止めずに未確認と示す。
  project.inspections.push({ id: 'INSPECTION-old', purpose: 'review', targetId: 'DESIGN-a' });
  assert.equal(phase(project, '設計').evidence.at(-1).state, '未確認');
});

test('設計書を確認済みにしても、資料と同じ版のテスト・レビューの結果を古くしない', () => {
  const project = sample();
  // 差分表示の Tool をオフにしていても、確認の記録は止めない。
  project.toolSettings = { disabled: ['analyze_spec_change', 'search_spec'] };
  const { table, start, judge } = inspector(project, 'review');
  judge(start(table().id, 'DESIGN-a'), 'pass', 'pass');
  delete project.designChecks;
  const others = () =>
    phaseGate(project).map((p) =>
      p.evidence.filter((e) => !/版の記録なし|^本文あり$/.test(e.reason)),
    );
  const before = others();
  const { version, specs } = checkOverview(project).designs['DESIGN-a'];
  confirmSpecs(project, {
    id: 'DESIGN-a',
    version,
    specs: Object.fromEntries(specs.map((s) => [s.id, s.version])),
  });
  assert.deepEqual(others(), before);
  assert.deepEqual(phase(project, '設計').counts, ['確認済み 2件']);
});

const security = (project) =>
  phase(project, 'セキュリティ').evidence.map((e) => [e.reason.startsWith('人の確認'), e.state]);

test('自動検査と人のセキュリティ確認を別の根拠として示し、一方の合格で他方を省かない', () => {
  const project = sample();
  assert.deepEqual(security(project), [
    [false, '確認済み'],
    [true, '確認済み'],
  ]);
  const { inspections, security: scans } = project;
  // 自動検査だけが合格
  project.inspections = inspections.filter((r) => r.purpose !== 'security');
  assert.deepEqual(security(project), [
    [false, '確認済み'],
    [true, '未確認'],
  ]);
  assert.equal(
    phase(project, 'セキュリティ').evidence[1].href,
    '/inspection?view=check&purpose=security&targetId=CHANGE-a',
  );
  assert.equal(gateTool(project).status, 'skipped');
  // 人の確認だけが合格
  project.inspections = inspections;
  project.security = { tables: [], results: [] };
  assert.deepEqual(security(project), [
    [false, '不足'],
    [true, '確認済み'],
  ]);
  // 人の不適合を、指摘のない自動検査で消さない。
  project.security = scans;
  inspections[1].items[0].status = 'fail';
  assert.deepEqual(security(project), [
    [false, '確認済み'],
    [true, '失敗'],
  ]);
  assert.equal(gateTool(project).status, 'failed');
  // レビューの記録やタスクを対象にした記録を、変更案のセキュリティ確認に数えない。
  inspections[1].targetId = 'TASK-a';
  assert.deepEqual(security(project)[1], [true, '未確認']);
});

test('セキュリティ確認がない古い案件は、失敗にせず未確認と示す', () => {
  const project = sample();
  for (const key of ['checklists', 'inspections', 'security', 'designChecks']) delete project[key];
  project.checklists = undefined;
  assert.deepEqual(security(project), [
    [false, '不足'],
    [true, '未確認'],
  ]);
  assert.equal(gateTool(project).status, 'skipped');
});

test('再提案しても人が記録した不適合を残し、現在の変更案を確認し直すと解消する', () => {
  const project = sample();
  const { table, start, judge, remove } = inspector(project, 'security');
  project.inspections = [];
  const list = table();
  const [first] = project.records;
  judge(start(list.id, first.id), 'fail');
  first.status = 'superseded';
  const next = { ...first, id: 'CHANGE-b', status: 'proposed', approvals: [] };
  const other = { ...next, id: 'CHANGE-other', taskId: 'TASK-other' };
  project.records.push(next, other);
  const human = (id) =>
    phase(project, 'セキュリティ')
      .evidence.filter((e) => e.reason.startsWith('人の確認') && e.ids[0] === id)
      .map((e) => e.state);
  assert.deepEqual(human(next.id), ['未確認', '失敗']);
  // 別のタスクの変更案には付けない。
  assert.deepEqual(human(other.id), ['未確認']);
  const run = start(list.id, next.id);
  assert.deepEqual(human(next.id), ['失敗']);
  judge(run, 'pass', 'pass');
  assert.deepEqual(human(next.id), ['確認済み']);
  // 表を削除して同じ表で確認できない場合も、別の表の全項目適合で解消できる。
  project.inspections.pop();
  const second = table('別の表');
  remove(list.id);
  assert.deepEqual(human(next.id), ['未確認', '失敗']);
  judge(start(second.id, next.id), 'pass', 'pass');
  assert.deepEqual(human(next.id), ['確認済み']);
});

test('変更案のレビューで削除した観点表の記録は、以後の別の表の全項目適合で外す', () => {
  const project = sample();
  const { table, start, judge, remove } = inspector(project, 'review');
  project.inspections = [];
  const states = () => phase(project, 'レビュー').evidence.map((e) => e.state);
  const first = table('表A');
  const second = table('表B');
  // 表Bの適合より後に記録した不適合は、表Aを削除しても残す。
  judge(start(second.id, 'CHANGE-a'), 'pass', 'pass');
  judge(start(first.id, 'CHANGE-a'), 'fail', 'pass');
  remove(first.id);
  assert.deepEqual(states(), ['確認済み', '古い結果']);
  // 確認の途中と不適合では外さない。
  const run = start(second.id, 'CHANGE-a');
  judge(run, 'pass');
  assert.deepEqual(states(), ['未確認', '古い結果']);
  judge(run, 'pass', 'fail');
  assert.deepEqual(states(), ['失敗', '古い結果']);
  judge(run, 'pass', 'pass');
  assert.deepEqual(states(), ['確認済み']);
  // 表を変更しただけの記録は、別の表が適合しても外さない。
  const third = table('表C');
  judge(start(third.id, 'CHANGE-a'), 'pass', 'pass');
  third.items[0].text = '変更した観点';
  judge(start(second.id, 'CHANGE-a'), 'pass', 'pass');
  assert.deepEqual(states(), ['確認済み', '古い結果']);
  // 適合した記録そのものが古くなれば、外した記録も戻す。
  project.checklists.find((t) => t.id === second.id).items[0].text = '変更';
  assert.deepEqual(states(), ['古い結果', '古い結果', '古い結果']);
});

// 後から付けた不適合の表示は、判定の日時だけでも、日時のない記録へ残した控えだけでも分かる。
for (const [purpose, name, prefix, targetId] of [
  ['review', 'レビュー', '', 'CHANGE-a'],
  ['security', 'セキュリティ', '人の確認：', 'CHANGE-a'],
  ['review', '設計', '設計レビュー：', 'DESIGN-a'],
])
  for (const source of ['日時', '控え'])
    test(name + 'は、適合の後に以前の記録へ付けた不適合を' + source + 'から失敗と示す', () => {
      const project = sample();
      project.inspections = [];
      const { table, start, judge } = inspector(project, purpose, source === '日時');
      const act = (run, ...states) => {
        judge(run, ...states);
        if (source === '日時')
          for (const row of project.inspections) {
            delete row.resolved;
            delete row.against;
          }
        return run;
      };
      const rows = () =>
        phase(project, name).evidence.filter(
          (e) => e.reason.startsWith(prefix) && e.ids[1]?.startsWith('INSPECTION-'),
        );
      const state = () => rows().map((e) => e.state);
      const list = table();
      const first = act(start(list.id, targetId), 'pass', 'pass');
      const second = act(start(list.id, targetId), 'pass', 'pass');
      assert.deepEqual(state(), ['確認済み']);
      act(first, null, 'fail');
      assert.deepEqual(state(), ['失敗']);
      assert.equal(rows()[0].reason, prefix + '適合の後に以前の記録へ不適合');
      assert.equal(rows()[0].ids[1], first.id);
      assert.match(rows()[0].href, new RegExp('view=history.*inspectionId=' + first.id));
      assert.equal(gateTool(project).status, 'failed');
      // 別の項目の適合では外さず、同じ項目の適合で外す。
      act(second, 'pass');
      assert.deepEqual(state(), ['失敗']);
      act(second, null, 'pass');
      assert.deepEqual(state(), ['確認済み']);
      // 付け直しも、不適合から適合へ直した場合も、最後の判定に従う。
      act(first, null, 'fail');
      assert.deepEqual(state(), ['失敗']);
      act(first, null, 'pass');
      assert.deepEqual(state(), ['確認済み']);
      // 不適合の後に始めた確認が適合すれば、戻らない。
      act(first, 'fail');
      const third = act(start(list.id, targetId), 'pass', 'pass');
      assert.deepEqual(state(), ['確認済み']);
      act(third, 'fail');
      act(third, 'pass');
      assert.deepEqual(state(), ['確認済み']);
      // 別の観点表の記録へ付けた不適合は、その表の行に示す。
      const other = table('別の表');
      act(start(other.id, targetId), 'fail');
      assert.deepEqual(state(), ['確認済み', '失敗']);
    });

test('判定の前後が分からない以前の記録は、工程完了チェックの表示を変えない', () => {
  const project = sample();
  project.inspections = [];
  const { table, start, judge } = inspector(project, 'review', true);
  const list = table();
  const first = judge(start(list.id, 'CHANGE-a'), 'pass', 'pass');
  const second = judge(start(list.id, 'CHANGE-a'), 'pass', 'pass');
  judge(first, 'fail');
  const states = () => phase(project, 'レビュー').evidence.map((e) => e.state);
  assert.deepEqual(states(), ['失敗']);
  for (const run of [first, second]) {
    delete run.resolved;
    delete run.against;
  }
  const { signoffs } = project;
  for (const unknown of [
    undefined,
    'こわれた値',
    signoffs.filter((row) => row.targetId !== second.id),
    signoffs.map((row) => ({ ...row, outcome: 'zz' })),
    signoffs.map((row) => ({ ...row, at: null })),
  ]) {
    project.signoffs = unknown;
    assert.deepEqual(states(), ['確認済み']);
  }
  // 日時のない以前の適合でも、これから付ける不適合は後だと分かる。
  delete project.signoffs;
  judge(first, 'fail');
  assert.deepEqual(states(), ['失敗']);
});

test('後から付けた人のセキュリティ確認の不適合は、確認を始め直しても、再提案しても残す', () => {
  const project = sample();
  project.inspections = [];
  const { table, start, judge } = inspector(project, 'security', true);
  const list = table();
  const first = judge(start(list.id, 'CHANGE-a'), 'pass', 'pass');
  judge(start(list.id, 'CHANGE-a'), 'pass', 'pass');
  judge(first, 'fail');
  const human = (id) =>
    phase(project, 'セキュリティ')
      .evidence.filter((e) => e.reason.startsWith('人の確認') && e.ids[0] === id)
      .map((e) => e.state);
  start(list.id, 'CHANGE-a');
  assert.deepEqual(human('CHANGE-a'), ['失敗']);
  project.inspections.pop();
  const [change] = project.records;
  change.status = 'superseded';
  project.records.push({ ...change, id: 'CHANGE-b', status: 'proposed', approvals: [] });
  assert.deepEqual(human('CHANGE-b'), ['未確認', '失敗']);
  judge(start(list.id, 'CHANGE-b'), 'pass', 'pass');
  assert.deepEqual(human('CHANGE-b'), ['確認済み']);
});

test('確認後に関係する資料の本文が変わると要再確認とし、変わった資料を画面だけに示す', () => {
  const project = sample();
  project.inspections = [];
  const design = project.documents.find((d) => d.id === 'DESIGN-a');
  design.title = '秘密の設計名';
  const review = inspector(project, 'review');
  const security = inspector(project, 'security');
  const runs = [review, security].map(({ table, start, judge }) =>
    judge(start(table().id, 'CHANGE-a'), 'pass', 'pass'),
  );
  const rows = () =>
    ['レビュー', 'セキュリティ'].flatMap((name) =>
      phase(project, name).evidence.filter((e) => e.ids[1]?.startsWith('INSPECTION-')),
    );
  const states = () => rows().map((e) => e.state);
  assert.deepEqual(states(), ['確認済み', '確認済み']);
  design.content += '  \n';
  design.title += '（改名）';
  assert.deepEqual(states(), ['確認済み', '確認済み']);
  const before = design.content;
  design.content = '直した設計';
  assert.deepEqual(states(), ['要再確認', '要再確認']);
  for (const row of rows()) {
    assert.match(row.reason, /資料が変更。再確認：設計書「秘密の設計名（改名）」$/);
    assert.equal(row.ids.at(-1), design.id);
    assert.match(row.href, /view=history/);
  }
  // 相談・Tool の結果には、変わった事実だけを含める。
  const sent = JSON.stringify(
    gateTool(project).details.filter((d) => /^(レビュー|セキュリティ)/.test(d)),
  );
  assert.match(sent, /要再確認 確認後に関係する資料が変更/);
  assert.doesNotMatch(sent + gateSummary(project), /DESIGN-a|秘密/);
  for (const version of Object.values(runs[0].materials))
    assert.ok(!(sent + gateSummary(project)).includes(version));
  // 確認を始めた後に変わった場合は判定を保存せず、始め直せば進められる。
  const [item] = runs[0].items;
  const record = { action: 'record', inspectionId: runs[0].id, itemId: item.id };
  assert.throws(
    () =>
      applyInspection(project, { ...record, status: 'pass', location: 'a', reason: 'b' }, trace),
    /設計資料が変更されました.*始め直して/,
  );
  review.judge(review.start(runs[0].checklistId, 'CHANGE-a'), 'pass', 'pass');
  security.judge(security.start(runs[1].checklistId, 'CHANGE-a'), 'fail', 'pass');
  assert.deepEqual(states(), ['確認済み', '失敗']);
  design.content = before;
  assert.match(rows()[1].reason, /不適合の記録後に関係する資料が変更/);
  // 控えのない以前の記録は、今までどおり資料の変更では古くしない。
  for (const run of project.inspections) {
    delete run.materials;
    delete run.materialsDigest;
  }
  assert.deepEqual(states(), ['確認済み', '失敗']);
});

test('後から付けた不適合は、以前の記録だけが控えた資料が変わっても残す', () => {
  for (const [purpose, name] of [
    ['review', 'レビュー'],
    ['security', 'セキュリティ'],
  ]) {
    const project = sample();
    project.inspections = [];
    const { table, start, judge } = inspector(project, purpose, true);
    const list = table();
    project.documents.push({ id: 'DESIGN-b', type: 'DESIGN', specIds: [], content: '別の設計' });
    const [plan] = project.plans;
    plan.sourceIds = ['DESIGN-a', 'DESIGN-b'];
    const first = start(list.id, 'CHANGE-a');
    plan.sourceIds = ['DESIGN-a'];
    const second = judge(start(list.id, 'CHANGE-a'), 'pass', 'pass');
    const row = () =>
      phase(project, name).evidence.find((e) => e.ids[1]?.startsWith('INSPECTION-'));
    judge(first, 'fail');
    assert.equal(row().state, '失敗');
    project.documents.at(-1).content = '直した設計';
    assert.deepEqual([row().state, row().ids[1]], ['失敗', first.id]);
    assert.deepEqual(overview(project).lateFailures, [first.id]);
    judge(second, 'pass');
    assert.equal(row().state, '確認済み');
    assert.deepEqual(overview(project).lateFailures, []);
  }
});

test('最後の判定の日時が壊れた記録では、以前の同じ判定の日時で前後を決めない', () => {
  const project = sample();
  project.inspections = [];
  const { table, start, judge } = inspector(project, 'review', true);
  const list = table();
  const first = start(list.id, 'CHANGE-a');
  const second = start(list.id, 'CHANGE-a');
  judge(second, 'pass', 'pass');
  judge(first, 'fail');
  judge(second, 'pass');
  for (const run of [first, second]) {
    delete run.resolved;
    delete run.against;
  }
  const state = () => phase(project, 'レビュー').evidence[0].state;
  assert.equal(state(), '確認済み');
  project.signoffs.at(-1).at = null;
  assert.equal(state(), '確認済み');
});

test('控えを読めない不適合の記録では、資料が変わったと言い切らない', () => {
  const project = sample();
  project.inspections = [];
  const { table, start, judge } = inspector(project, 'security');
  const run = judge(start(table().id, 'CHANGE-a'), 'fail');
  run.materialsDigest = 'zz';
  const row = phase(project, 'セキュリティ').evidence.find((e) => e.ids[1] === run.id);
  assert.equal(row.state, '要再確認');
  assert.match(row.reason, /不適合の記録あり。確認した資料の控えを読めません/);
});
