import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../../../../app/core/patch.mjs';
import { specVersion } from '../../../../app/services/design/spec-checks.mjs';
import { editNonfunctional } from '../../../../app/services/design/nonfunctional.mjs';
import { applyInspection } from '../../../../app/services/inspection/checklists.mjs';
import {
  conditions,
  fingerprint,
  selectionConditions,
} from '../../../../app/services/testing/current.mjs';
import { gateSummary, gateTool } from '../../../../app/services/tasks/phase-gate.mjs';
import {
  decide,
  overview,
  pastEvidence,
  reasonLimit,
} from '../../../../app/services/tasks/phase-decisions.mjs';
import * as trace from '../../../../app/core/trace.mjs';

// 4つの工程の根拠がそろった合成の案件。
function sample() {
  const specIds = ['SPEC-a'];
  const documents = [
    { id: 'SPEC-a', type: 'SPEC', title: '貸出の仕様', content: '貸し出す' },
    { id: 'DESIGN-a', type: 'DESIGN', title: '貸出の設計', specIds, content: '設計本文' },
    { id: 'FLOW-a', type: 'FLOW', title: '貸出の流れ', specIds, content: '流れ' },
  ];
  const steps = [{ id: 'STEP-a', title: '作る', dependsOn: [] }];
  const plans = [{ id: 'PLAN-a', title: '計画', specIds, sourceIds: ['DESIGN-a'], steps }];
  const tasks = [
    {
      id: 'TASK-a',
      title: '貸出を作る',
      stepId: 'STEP-a',
      planId: 'PLAN-a',
      status: 'done',
      dependsOn: [],
    },
  ];
  const patch = 'synthetic';
  const change = {
    id: 'CHANGE-a',
    title: '貸出の変更',
    taskId: 'TASK-a',
    specIds,
    status: 'applied',
    patch,
    digest: digest(patch),
    resultId: 'AI-a',
    targetVersion: 'v1',
    approvals: [{ changeId: 'CHANGE-a', digest: digest(patch) }],
  };
  const item = { id: 'ITEM-a', text: '入力' };
  const project = {
    id: 'P',
    toolSettings: { disabled: [], runner: { image: 'synthetic' } },
    documents,
    plans,
    tasks,
    records: [
      change,
      ...documents.map(({ id, title }) => ({ id, title, specIds })),
      ...tasks,
      ...plans,
    ],
    links: [],
    umlDiagrams: [{ id: 'UML-a', title: '全体図', content: 'graph' }],
    checklists: [
      { id: 'CHECKLIST-a', title: 'レビュー', items: [item], purpose: 'review' },
      { id: 'CHECKLIST-sec', title: '安全', items: [item], purpose: 'security' },
    ],
    inspections: [],
    designChecks: {
      'DESIGN-a': { projectId: 'P', specs: { 'SPEC-a': { version: specVersion(documents[0]) } } },
    },
    security: {
      tables: [{ id: 'TABLE-a', items: ['secretLog'] }],
      results: [],
    },
  };
  inspect(project, 'review');
  inspect(project, 'security');
  scan(project);
  const row = {
    id: 'TEST-a',
    title: '貸せる',
    changeId: change.id,
    designId: 'DESIGN-a',
    specIds,
    input: '備品1',
    expected: '貸出中',
    runs: [{ id: 'RUN-a', caseId: 'TEST-a', changeId: change.id, status: 'passed' }],
    status: 'passed',
  };
  project.testCases = [
    {
      ...row,
      sourceHash: fingerprint(project, change, 'DESIGN-a'),
      conditionsHash: conditions(row),
    },
  ];
  project.checklists[0].items[0].text = '入力';
  const items = Object.fromEntries(
    ['availability', 'performance', 'operation', 'migration', 'security', 'environment'].map(
      (key) => [key, { decision: 'unneeded', target: '', reason: '試作' }],
    ),
  );
  editNonfunctional(project, { revision: null, items });
  return project;
}
function inspect(project, purpose, status = 'pass') {
  const checklistId = purpose === 'review' ? 'CHECKLIST-a' : 'CHECKLIST-sec';
  const run = {
    id: 'INSPECTION-' + purpose + project.inspections.length,
    targetId: 'CHANGE-a',
    checklistId,
    purpose,
    targetHash: digest(JSON.stringify(project.records[0])),
    items: [{ id: 'ITEM-a', text: '入力', status }],
  };
  project.inspections.push(run);
  return run;
}
function scan(project, findings = []) {
  project.security.results.push({
    id: 'SEC-' + project.security.results.length,
    changeId: 'CHANGE-a',
    changeDigest: project.records[0].digest,
    specIds: ['SPEC-a'],
    table: { id: 'TABLE-a', items: ['secretLog'] },
    findings,
    scanned: [{ path: 'a.js', startLine: 1, endLine: 2 }],
  });
}

function desk(project = sample(), db = { displayName: '田中' }) {
  const bodies = new Map();
  const read = (id) => bodies.get(id);
  const look = () => overview(db, project, read).phases;
  const phase = (key) => look().find((row) => row.key === key);
  const judge = (key, input = {}) =>
    decide(
      db,
      project,
      { phase: key, result: 'done', reason: '', shown: phase(key).shown, ...input },
      ({ id, body }) => bodies.set(id, body),
    );
  const all = () => ['requirements', 'design', 'build', 'test'].map((key) => judge(key));
  // 工程ごとに、変わったと示す対象だけを返す。
  const changed = () =>
    Object.fromEntries(
      look()
        .filter((row) => row.changes.length)
        .map((row) => [row.key, row.changes.map((item) => item.label + item.text)]),
    );
  return { project, db, bodies, read, look, phase, judge, all, changed };
}

test('4つの工程の判定を、理由・日時・名前・根拠・資料の版とともに残す', () => {
  const { project, bodies, phase, all, judge, changed, db, read } = desk();
  for (const key of ['requirements', 'design', 'build', 'test'])
    assert.deepEqual([phase(key).reasonRequired, phase(key).decisions], [false, []], key);
  const rows = all();
  assert.deepEqual(changed(), {});
  assert.deepEqual(
    rows.map((row) => Object.keys(row.materials)),
    [['SPEC-a'], ['SPEC-a', 'DESIGN-a', 'FLOW-a', 'UML-a'], [], []],
  );
  for (const row of rows) {
    assert.match(row.id, /^GATE-/);
    assert.match(row.at, /^\d{4}-.*Z$/);
    assert.equal(row.name, '田中');
    assert.ok(bodies.has(row.id));
  }
  assert.deepEqual(phase('design').decisions[0].counts, ['設計　確認済み 1件']);
  // やり直しは新しい判定として足し、以前の判定は1文字も変えない。
  const saved = JSON.stringify(project.phaseDecisions);
  db.displayName = '佐藤';
  judge('design', { result: 'rejected', reason: ' 図が足りない\n見直す ' });
  assert.equal(JSON.stringify(project.phaseDecisions.slice(0, 4)), saved);
  assert.deepEqual(
    phase('design').decisions.map((row) => [row.label, row.reason, row.name]),
    [
      ['差し戻し', '図が足りない\n見直す', '佐藤'],
      ['完了', '', '田中'],
    ],
  );
  const past = pastEvidence(project, rows[1].id, read);
  assert.deepEqual(past.rows, [
    { phase: '設計', state: '確認済み', reason: '本文あり', targets: ['貸出の設計'] },
  ]);
  assert.throws(() => pastEvidence(project, 'GATE-x', read), /見つかりません/);
  // 前の工程が差し戻しでも判定でき、どの工程かを示す。
  assert.deepEqual(phase('design').undecided, []);
  assert.deepEqual(phase('build').undecided, ['設計（差し戻し）']);
  judge('test');
});

test('確認済みでない根拠があるときだけ理由を求め、表示と違えば残さない', () => {
  const empty = desk({ id: 'P', documents: [], records: [], links: [], tasks: [], plans: [] }, {});
  assert.deepEqual(empty.phase('test').undecided, [
    '要件定義（未判定）',
    '設計（未判定）',
    '製造（未判定）',
  ]);
  for (const reason of ['', ' \n'])
    assert.throws(() => empty.judge('test', { reason }), /理由を書いてください/);
  assert.equal(empty.judge('test', { result: 'conditional', reason: '手で確かめた' }).name, null);

  const { project, phase, judge } = desk();
  for (const input of [
    { result: 'ok' },
    { result: 'toString' },
    { phase: 'release' },
    { reason: undefined },
    { reason: 'あ'.repeat(reasonLimit + 1) },
    { reason: '\ud800' },
  ])
    assert.throws(() => judge('build', input));
  const { shown } = phase('build');
  project.tasks[0].status = 'pending';
  assert.throws(() => judge('build', { shown, reason: '理由' }), /表示した後に/);
  project.tasks[0].status = 'done';
  judge('build', { shown });
  // 別の画面で先に判定した場合や、二重に送った場合も、見ていない判定の上には足さない。
  assert.throws(() => judge('build', { shown }), /表示した後に/);
  assert.equal(project.phaseDecisions.length, 1);
  project.toolSettings = { disabled: ['check_phase_gate'] };
  assert.throws(() => judge('build', { shown: null }), /オフ/);
  assert.equal(phase('build').gate, null);
  assert.equal(phase('build').decisions.length, 1);
});

test('中身も状態も同じなら、変更ありにしない', () => {
  const cases = {
    'テストを再実行して、また成功した': (p) =>
      p.testCases[0].runs.push({ id: 'RUN-b', caseId: 'TEST-a', status: 'passed' }),
    '同じ観点表で確認し直し、また適合した': (p) => inspect(p, 'review'),
    '人のセキュリティ確認をやり直し、また適合した': (p) => inspect(p, 'security'),
    '同じ範囲を再検査し、また指摘がなかった': (p) => scan(p),
    表示名だけが変わった: (p, db) => (db.displayName = '別人'),
    判定の日時と名前だけが変わった: (p) =>
      p.phaseDecisions.forEach((row) => Object.assign(row, { at: 'x', name: '別人' })),
    確認の記録の日時と名前だけが変わった: (p) =>
      (p.signoffs = [{ kind: 'approve', targetId: 'CHANGE-a', at: 'x', name: '別人' }]),
    仕様を確認した日時だけが変わった: (p) =>
      (p.designChecks['DESIGN-a'].specs['SPEC-a'].confirmedAt = 'x'),
    '資料・計画・タスク・ケースの名前だけが変わった': (p) => {
      for (const row of [...p.documents, ...p.umlDiagrams, ...p.plans, ...p.tasks, ...p.testCases])
        row.title += '（改）';
    },
    行末の空白と改行コードだけが変わった: (p) => (p.documents[0].content = '貸し出す  \r\n'),
    非機能要件を同じ内容で保存した: (p) =>
      editNonfunctional(p, {
        revision: p.nonfunctional.revision,
        items: p.nonfunctional.items,
      }),
    作業を中断した: (p) => (p.tasks[0].checkpoint = { checked: [], remaining: [] }),
  };
  for (const [name, edit] of Object.entries(cases)) {
    const { project, db, all, changed } = desk();
    all();
    edit(project, db);
    assert.deepEqual(changed(), {}, name);
  }
});

test('中身・対象・状態のどれか1つが変われば、その工程だけに何が変わったかを示す', () => {
  const extra = { id: 'DESIGN-b', type: 'DESIGN', title: '別', content: '別', specIds: ['SPEC-a'] };
  const cases = [
    [
      '仕様書の本文',
      (p) => (p.documents[0].content = '返す'),
      {
        requirements: ['仕様書「貸出の仕様」内容が変わりました'],
        design: [
          '仕様書「貸出の仕様」内容が変わりました',
          '設計書「貸出の設計」設計：確認済み 1件 → 要再確認 1件',
        ],
      },
    ],
    [
      '非機能要件の目標',
      (p) => (p.nonfunctional.items.security.reason = '社内だけ'),
      { requirements: ['非機能要件「セキュリティ」内容が変わりました'] },
    ],
    [
      '設計書の本文',
      (p) => (p.documents[1].content = '別'),
      /^{"design":.*設計書「貸出の設計」内容/,
    ],
    [
      '図の本文',
      (p) => (p.documents[2].content = '別'),
      { design: ['フロー図「貸出の流れ」内容が変わりました'] },
    ],
    [
      'UML の図',
      (p) => (p.umlDiagrams[0].content = '別'),
      { design: ['UML の図「全体図」内容が変わりました'] },
    ],
    ['図の削除', (p) => (p.umlDiagrams = []), { design: ['UML の図「全体図」対象から外れました'] }],
    [
      '設計書の追加',
      (p) => {
        p.documents.push(extra);
        p.records.push({ id: extra.id, title: extra.title, specIds: extra.specIds });
      },
      { design: ['設計書「別」対象に加わりました'] },
    ],
    [
      '計画の工程',
      (p) => (p.plans[0].steps[0].title = '作り直す'),
      { build: ['実装計画「計画」内容が変わりました'] },
    ],
    [
      'タスクの作業内容',
      (p) => (p.tasks[0].description = '別の作業'),
      { build: ['タスク「貸出を作る」内容が変わりました'] },
    ],
    [
      'タスクの状態',
      (p) => (p.tasks[0].status = 'in_progress'),
      { build: ['タスク「貸出を作る」タスク：確認済み 1件 → 不足 1件'] },
    ],
    [
      'レビューの不適合',
      (p) => inspect(p, 'review', 'fail'),
      { build: ['変更案「貸出の変更」レビュー：確認済み 1件 → 失敗 1件'] },
    ],
    [
      '観点表の項目',
      (p) => (p.checklists[0].items = [{ id: 'ITEM-a', text: '別の観点' }]),
      { build: ['変更案「貸出の変更」レビュー：確認済み 1件 → 古い結果 1件'] },
    ],
    [
      '検査の指摘',
      (p) => scan(p, [{ path: 'a.js', line: 1, item: 'secretLog' }]),
      { build: ['変更案「貸出の変更」セキュリティ：確認済み 2件 → 失敗 1件、確認済み 1件'] },
    ],
    [
      'テストの失敗',
      (p) => {
        p.testCases[0].runs.push({ id: 'RUN-b', caseId: 'TEST-a', status: 'failed' });
        p.testCases[0].status = 'failed';
      },
      { test: ['テストケース「貸せる」テスト：確認済み 1件 → 失敗 1件'] },
    ],
    [
      'テストの条件',
      (p) => (p.testCases[0].expected = '貸出不可'),
      { test: ['テストケース「貸せる」内容が変わりました、テスト：確認済み 1件 → 古い結果 1件'] },
    ],
    [
      '変更案の差分',
      (p) => Object.assign(p.records[0], { patch: 'other', digest: digest('other') }),
      /"build":\["変更案「貸出の変更」内容が変わりました.*"test":\["変更案「貸出の変更」内容が/,
    ],
    [
      '反映前の試験の失敗',
      (p) => {
        const [row] = p.records;
        const receipt = { status: 'failed', basis: 'b', patchDigest: 'd', targets: ['t'] };
        row.lastTest = { ...receipt, conditions: selectionConditions(p, row, receipt) };
      },
      { build: ['変更案「貸出の変更」実装：直近の選択範囲の試験が失敗しました'] },
    ],
  ];
  for (const [name, edit, expected] of cases) {
    const { project, all, changed } = desk();
    all();
    edit(project);
    if (expected instanceof RegExp) assert.match(JSON.stringify(changed()), expected, name);
    else assert.deepEqual(changed(), expected, name);
  }
  // 元に戻れば、変更ありも消える。判定し直しても消える。
  const { project, all, changed, judge } = desk();
  all();
  project.documents[0].content = '返す';
  project.documents[0].content = '貸し出す';
  assert.deepEqual(changed(), {});
  project.umlDiagrams[0].content = '別';
  assert.deepEqual(Object.keys(changed()), ['design']);
  judge('design');
  assert.deepEqual(changed(), {});
});

test('根拠の文言と種類が変わっても誤って変更ありとせず、中身の変更は示す', () => {
  const { project, bodies, all, phase, changed } = desk();
  const rows = all();
  for (const [id, body] of bodies) {
    const saved = JSON.parse(body);
    for (const row of saved.rows) row.reason = '以前の文言';
    bodies.set(id, JSON.stringify(saved));
  }
  assert.deepEqual(changed(), {}, '文言だけ');
  // 以前の番号の判定は、根拠の行が今より少なくても状態を比べない。
  for (const row of rows) row.method = 0;
  for (const [id, body] of bodies)
    bodies.set(id, JSON.stringify({ ...JSON.parse(body), rows: [] }));
  assert.deepEqual(changed(), {}, '種類が増えた');
  assert.match(phase('build').notes[0], /判定の方法が変わった/);
  project.documents[0].content = '返す';
  project.tasks[0].description = '別の作業';
  assert.deepEqual(changed(), {
    requirements: ['仕様書「貸出の仕様」内容が変わりました'],
    design: ['仕様書「貸出の仕様」内容が変わりました'],
    build: ['タスク「貸出を作る」内容が変わりました'],
  });
});

test('壊れた判定があっても表示と記録を続け、読めないことを示して消さない', () => {
  for (const broken of [
    'こわれた値',
    { a: 1 },
    1,
    null,
    [null, { id: 'GATE-x', phase: 'design' }],
  ]) {
    const { project, db, read, phase, judge } = desk();
    project.phaseDecisions = broken;
    assert.ok(overview(db, project, read).unreadable > 0);
    assert.equal(phase('design').decisions.length, 0);
    judge('design');
    assert.equal(phase('design').decisions.length, 1);
    const kept = Array.isArray(broken) ? broken : [broken];
    assert.deepEqual(project.phaseDecisions.slice(0, kept.length), kept);
  }
  for (const body of [undefined, '', '{', 'null', '{}', '{"rows":1}']) {
    const { project, bodies, phase, judge, changed, read } = desk();
    const row = judge('design');
    bodies.set(row.id, body);
    assert.match(phase('design').notes[0], /一部を読めない/);
    assert.deepEqual(changed(), {});
    project.documents[0].content = '返す';
    assert.deepEqual(Object.keys(changed()), ['design']);
    assert.throws(() => pastEvidence(project, row.id, read), /根拠を読めません/);
    row.materials = null;
    assert.match(phase('design').notes[0], /確認できません/);
    assert.equal(phase('design').decisions.length, 1);
  }
});

test('判定を残しても、工程確認の集計と Tool の結果、ほかの記録は変わらない', () => {
  const { project, all, judge } = desk();
  const rest = () => JSON.stringify({ ...project, phaseDecisions: undefined });
  const before = [gateSummary(project), JSON.stringify(gateTool(project)), rest()];
  all();
  judge('test', { result: 'rejected', reason: '秘密の理由' });
  assert.deepEqual([gateSummary(project), JSON.stringify(gateTool(project)), rest()], before);
  // 判定の後も、確認の記録をそのまま続けられる。
  const run = applyInspection(
    project,
    {
      action: 'record',
      inspectionId: project.inspections[0].id,
      itemId: 'ITEM-a',
      status: 'pass',
      location: 'a.js',
      reason: '確認した',
    },
    trace,
  );
  assert.equal(run.items[0].status, 'pass');
});
