import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { overview } from '../../app/services/inspection/checklists.mjs';
import { phaseGate, gateSummary, gateTool } from '../../app/services/tasks/phase-gate.mjs';
import { matrix, traceSummary } from '../../app/services/review/traceability.mjs';
import { standings } from '../../app/services/security/standing.mjs';
import { designChecks } from '../../app/services/design/spec-checks.mjs';
import { approvalContext, scope } from '../../app/services/testing/current.mjs';
import { catalog, settingsRevision } from '../../app/services/review/tools.mjs';
import { clear, answer } from '../helpers/chat-candidates.mjs';
import { chat, start } from '../helpers/implementation-context.mjs';

const name = '記録者 甲乙';
const patch =
  'diff --git a/note.txt b/note.txt\n--- a/note.txt\n+++ b/note.txt\n@@ -1 +1 @@\n-initial\n+changed\n';

// 設計書も根拠に入るため、根拠を4件にそろえる。
const evidenceIds = ['E1', 'E2', 'E3', 'E4'];
const compare = { ...clear, candidates: clear.candidates.map((c) => ({ ...c, evidenceIds })) };
const generate = answer(patch, ['変更']);
for (const block of generate.blocks)
  Object.assign(block, { evidenceIds, checks: evidenceIds.map(() => block.checks[0]) });

// 判定と照合に使う値をすべて集める。日時と名前の違いで1つでも変わってはならない。
function judge(project, changeId) {
  const { documents, versions, check } = designChecks(project);
  return JSON.stringify({
    inspections: overview(project),
    gate: phaseGate(project),
    gateText: [gateSummary(project), gateTool(project)],
    matrix: matrix(project),
    trace: traceSummary(project, 'TASK-a'),
    security: standings(project),
    designs: documents.filter((d) => d.type === 'DESIGN').map(check),
    versions: [...versions],
    testing: [
      scope(project, changeId, null),
      approvalContext(
        project,
        project.records.find((r) => r.id === changeId),
      ),
    ],
    settings: settingsRevision(project),
  });
}

async function operate(app) {
  const projectId = app.ids.projectId;
  const post = (path, body) => app.ok(path, { projectId, ...body });
  updateProjects(app.c, (db) => {
    const [p] = db.projects;
    const plan = {
      id: 'PLAN-a',
      title: '計画',
      specIds: ['SPEC-a'],
      sourceIds: ['SPEC-a'],
      steps: [],
    };
    p.documents[0].specIds = ['SPEC-a'];
    p.plans = [plan];
    p.records.push(plan);
    p.tasks[0].planId = plan.id;
  });
  // 設計の確認
  const design = await post('/api/design', {
    action: 'create',
    type: 'DESIGN',
    title: '保存の設計',
    content: '保存する',
    sourceIds: ['SPEC-a'],
  });
  const before = (await app.ok('/api/design?projectId=' + projectId)).designChecks;
  const { version, specs } = before.designs[design.id];
  const confirmed = await post('/api/design?expectedProjectId=' + projectId, {
    action: 'confirmSpecs',
    id: design.id,
    version,
    specs: Object.fromEntries(specs.map((s) => [s.id, s.version])),
  });
  // 提案・レビュー・セキュリティ
  await app.impact({ targets: [{ file: 'note.txt' }] });
  const extra = { targetPaths: ['note.txt'], sourceIds: ['TASK-a', 'SPEC-a'] };
  const compared = await app.send(extra, compare);
  assert.equal(compared.status, 'compared', JSON.stringify(compared));
  const made = await app.send(
    { ...extra, comparisonId: compared.comparisonId, candidateId: 'C1' },
    generate,
  );
  const { status, body: change } = await app.take(made.resultId);
  assert.equal(status, 200, JSON.stringify(change));
  const table = await post('/api/inspection', {
    action: 'create',
    title: 'レビュー観点',
    purpose: 'review',
    items: [{ text: '範囲を見る' }],
  });
  const { targets } = await app.ok('/api/inspection');
  const run = await post('/api/inspection', {
    action: 'select',
    checklistId: table.id,
    purpose: 'review',
    targetId: change.id,
    targetHash: targets.find((r) => r.id === change.id).hash,
  });
  const judged = await post('/api/inspection', {
    action: 'record',
    inspectionId: run.id,
    itemId: run.items[0].id,
    status: 'pass',
    location: 'note.txt',
    reason: '問題なし',
  });
  // 候補が見つかった検査を、人の判断で確認済みにする
  const secTable = await post('/api/security', {
    action: 'create',
    name: '検査',
    items: ['permission'],
  });
  const finding = { path: 'note.txt', startLine: 1, code: 'deleteUser(id);' };
  const { id: resultId } = await post('/api/security', {
    action: 'inspect',
    tableId: secTable.id,
    changeId: change.id,
    blocks: [finding],
  });
  const security = await app.ok('/api/security');
  assert.equal(security.signer, name);
  const confirm = {
    action: 'confirm',
    resultId,
    expectedChangeVersion: security.changeVersions[change.id],
    expectedItems: ['permission'],
    acceptedUnchecked: security.results[0].unchecked,
  };
  await post('/api/security', confirm);
  return { design, confirmed, change, run, judged };
}

test('一連の操作に日時と名前を残し、名前や日時の違いでは判定も照合も変わらない', async (t) => {
  const app = await start(t);
  await app.ok('/api/display-name', { displayName: name });
  const { design, confirmed, change, run, judged } = await operate(app);
  const row = confirmed.designChecks.designs[design.id];
  assert.equal(row.specs[0].checkedBy, name);
  assert.deepEqual(
    row.history.map((h) => [h.name, h.specs]),
    [[name, ['仕様']]],
  );
  assert.equal(judged.signoffs.items[run.items[0].id].name, name);

  const readResult = async () => (await app.ok('/api/security')).results[0];
  const secured = await readResult();
  assert.deepEqual(secured.confirmations, [{ at: secured.confirmation.confirmedAt, name }]);
  assert.equal(secured.standing, 'confirmed');

  // 却下は記録だけを残し、変更案の状態も判定も変えない。同じ内容は二重に残さない。
  const before = judge(app.project(), change.id);
  const saved = JSON.stringify(app.project().records.find((r) => r.id === change.id));
  const { selectionRevision } = await app.ok('/api/implementation');
  const decline = { ...app.ids, changeId: change.id, digest: change.digest, selectionRevision };
  const rejected = await app.ok('/api/implementation/reject', decline);
  assert.equal(rejected.signoffs.rejections[0].name, name);
  assert.equal(judge(app.project(), change.id), before);
  assert.equal(JSON.stringify(app.project().records.find((r) => r.id === change.id)), saved);
  for (const bad of [
    {},
    { digest: 'x' },
    { selectionRevision: selectionRevision + 1 },
    { changeId: 'CHANGE-x' },
  ])
    assert.equal(
      (await app.call('/api/implementation/reject', { ...decline, ...bad })).status,
      409,
    );

  // 表示名を変えた後の承認は新しい名前で残り、過去の名前は変わらない。
  await app.ok('/api/display-name', { displayName: '' });
  const applied = await app.approve(change, [change.blocks[0].id]);
  assert.equal(applied.body.status, 'applied', JSON.stringify(applied.body));
  const view = await app.ok('/api/implementation');
  assert.equal(view.signer, null);
  assert.deepEqual(view.signoffs[change.id].approvals, [
    {
      at: app.project().records.find((r) => r.id === change.id).approvals[0].appliedAt,
      name: null,
    },
  ]);
  assert.equal(view.signoffs[change.id].rejections[0].name, name);
  assert.ok(view.changes.every((c) => !('signoffs' in c)));
  const list = (await app.ok('/api/inspection')).inspections;
  assert.equal(list[0].signoffs.started.name, name);

  // 名前と日時だけを変える・消す・壊す。判定と照合の値は1文字も変わらない。
  const base = judge(app.project(), change.id);
  const gate = await app.ok('/api/conflicts?projectId=PROJECT-a&taskId=TASK-a');
  const { signoffs, ...body } = app.project();
  assert.ok(signoffs.length >= 6);
  assert.ok(!JSON.stringify(body).includes(name), '判定に使う本体へ名前を入れない');
  for (const edit of [
    (db, p) =>
      p.signoffs.forEach((r) => Object.assign(r, { name: '別人', at: '2020-01-01T00:00:00.000Z' })),
    (db) => (db.displayName = '別人'),
    (db, p) => (p.signoffs = []),
    (db, p) => (p.signoffs = 'broken'),
    (db, p) => {
      delete p.signoffs;
      delete db.displayName;
    },
  ]) {
    updateProjects(app.c, (db) => void edit(db, db.projects[0]));
    assert.equal(judge(app.project(), change.id), base);
    assert.deepEqual(await app.ok('/api/conflicts?projectId=PROJECT-a&taskId=TASK-a'), gate);
  }
  // 以前の形式（日時だけがある記録）をそのまま開け、日時だけを示して操作も続けられる。
  const old = await app.ok('/api/implementation');
  assert.deepEqual(Object.keys(old.signoffs[change.id].approvals[0]), ['at']);
  const oldRun = (await app.ok('/api/inspection')).inspections[0];
  assert.deepEqual([oldRun.signoffs.started, Object.values(oldRun.signoffs.items)], [null, [null]]);
  const oldDesign = (await app.ok('/api/design?projectId=PROJECT-a')).designChecks.designs[
    design.id
  ];
  assert.deepEqual(oldDesign.history, [{ at: row.specs[0].checkedAt, specs: ['仕様'] }]);
  assert.deepEqual((await readResult()).confirmations, [{ at: secured.confirmation.confirmedAt }]);
  // 記録の欄がない案件でも、次の確認から日時と名前（未入力は名前なし）を残せる。
  const { targets, checklists } = await app.ok('/api/inspection');
  const table = checklists.find((row) => row.purpose === 'review');
  const target = targets.find((row) => row.id === 'SPEC-a');
  const again = await app.ok('/api/inspection', {
    projectId: 'PROJECT-a',
    action: 'select',
    checklistId: table.id,
    purpose: 'review',
    targetId: target.id,
    targetHash: target.hash,
  });
  assert.equal(again.signoffs, undefined, '保存する確認記録と同じ応答に名前を混ぜない');
  const next = (await app.ok('/api/inspection')).inspections.at(-1);
  assert.equal(next.signoffs.started.name, null);
  assert.match(next.signoffs.started.at, /^\d{4}-/);
});

test('表示名と記録の日時は、相談・依頼・Tool の結果のどれにも入れない', async (t) => {
  const app = await start(t);
  await app.ok('/api/display-name', { displayName: name });
  const { change, judged } = await operate(app);
  const { selectionRevision } = await app.ok('/api/implementation');
  await app.ok('/api/implementation/reject', {
    ...app.ids,
    changeId: change.id,
    digest: change.digest,
    selectionRevision,
  });
  const clean = (value, label) => {
    const text = JSON.stringify(value);
    assert.ok(!text.includes(name), label);
    for (const { at } of app.project().signoffs) assert.ok(!text.includes(at), label + ' の日時');
    // 変更案の確認で控えた資料の版も送らない。
    for (const { materials, materialsDigest } of app.project().inspections)
      for (const version of [materialsDigest, ...Object.values(materials)])
        assert.ok(!text.includes(version), label + ' の資料の版');
  };
  assert.ok(judged.signoffs.history.length);
  const [noted] = app.project().inspections;
  assert.ok(Object.keys(noted.materials).length, '確認に使った資料を控えている');
  const { choices } = await app.ok('/api/ai-rules/instructions?tracked');
  const sourceIds = choices
    .map((row) => row.id)
    .filter((id) => !/^(check_phase_gate|suggest_next_task|spec-change|check_trace)/.test(id));
  const [, shown] = await app.review({ targetPaths: ['note.txt'], sourceIds });
  clean(shown, '依頼');
  clean(app.sent, '送信済みの依頼');
  clean(choices, '添付の候補');
  const project = app.project();
  const { resultId } = project.aiResults.at(-1);
  let answered = 0;
  for (const tool of catalog) {
    const result = await app.call('/api/implementation/tools/call', {
      name: tool.name,
      arguments: { projectId: 'PROJECT-a', taskId: 'TASK-a', resultId },
    });
    if (result.status === 200) answered++;
    clean(result.body, tool.name);
  }
  assert.ok(answered >= 5, 'Tool の結果を実際に調べる: ' + answered);
  clean([gateSummary(project), gateTool(project), traceSummary(project, 'TASK-a')], '要約');
  clean(await app.ok(chat + '&taskId=TASK-a').catch(() => null), '会話');
  assert.equal(readProjects(app.c).displayName, name);
});
