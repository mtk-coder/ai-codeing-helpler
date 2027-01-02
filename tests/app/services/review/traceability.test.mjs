import test from 'node:test';
import assert from 'node:assert/strict';
import { matrix, traceSummary } from '../../../../app/services/review/traceability.mjs';
import { digest } from '../../../../app/core/patch.mjs';
import { handle } from '../../../../app/server/testing.mjs';
import { applyInspection } from '../../../../app/services/inspection/checklists.mjs';
import { checkSignoffs } from '../../../../app/services/projects/signoffs.mjs';
import { specVersion } from '../../../../app/services/design/spec-checks.mjs';
import * as trace from '../../../../app/core/trace.mjs';
import { setup } from '../../../helpers/review.mjs';
import { seed, caseHistory } from '../../../helpers/traceability.mjs';

test('変更単位で判定し、承認・検証範囲・履歴を混同しない', (t) => {
  const { repo, aux } = setup(t);
  const { project: p, projectId, plan, spec, design, other } = seed(repo, aux);
  const task = p.tasks[0];
  const cells = () => matrix(p, plan.id).rows[0].cells;
  assert.equal(cells().implementation.state, '未実施');
  assert.equal(cells().test.state, '未紐付け');
  assert.equal(traceSummary(p, task.id).status, 'failed');
  const change = trace.upsertRecord(p, {
    id: 'CHANGE-1',
    title: '在庫',
    taskId: task.id,
    planId: plan.id,
    specIds: [spec.id],
    patch: 'diff',
    digest: digest('diff'),
    status: 'proposed',
    approvals: [],
    blocks: [{ file: 'stock.js' }],
  });
  change.approvals.push({
    changeId: change.id,
    blocks: [{ file: 'stock.js' }],
    digest: change.digest,
  });
  assert.equal(cells().implementation.state, '部分');
  change.status = 'applied';
  assert.equal(cells().implementation.state, '反映済み');
  const table = {
    id: 'CHECK-1',
    title: '試験',
    purpose: 'test',
    items: [{ id: 'ITEM-1', text: '照合' }],
  };
  const review = {
    id: 'CHECK-2',
    title: '確認',
    purpose: 'review',
    items: [
      { id: 'ITEM-2', text: '在庫' },
      { id: 'ITEM-3', text: '状態' },
    ],
  };
  p.checklists = [table, review];
  for (const r of p.checklists) trace.upsertRecord(p, r);
  const db = { activeProjectId: projectId, projects: [p] };
  const request = (path, body) =>
    handle(
      {
        method: 'POST',
        url: new URL('http://localhost/api/testing/' + path),
        body: { projectId, ...body },
      },
      { ...trace, updateProjects: (_, fn) => fn(db) },
    );
  const row = request('generate', {
    changeId: change.id,
    designId: design.id,
    selectedItems: [{ checklistId: table.id, itemId: 'ITEM-1' }],
    scenarios: [
      {
        itemId: 'ITEM-1',
        title: '注文',
        precondition: '在庫あり',
        steps: ['保存'],
        input: 1,
        expected: 2,
        kinds: ['unit'],
      },
    ],
  }).cases[0];
  assert.equal(cells().test.state, '未実施');
  request('record', { caseId: row.id, actual: 0 });
  assert.equal(cells().test.state, '失敗');
  request('record', { caseId: row.id, actual: 2 });
  assert.equal(cells().test.state, '合格');
  const run = applyInspection(
    p,
    {
      action: 'select',
      purpose: 'review',
      checklistId: review.id,
      targetId: change.id,
      targetHash: digest(JSON.stringify(change)),
    },
    trace,
  );
  const record = (itemId, status) =>
    applyInspection(
      p,
      {
        action: 'record',
        inspectionId: run.id,
        itemId,
        status,
        location: 'stock.js',
        reason: '照合',
      },
      trace,
    );
  assert.equal(cells().review.state, '未実施');
  record('ITEM-2', 'pass');
  assert.equal(cells().review.state, '部分');
  record('ITEM-3', 'fail');
  assert.equal(cells().review.state, '失敗');
  record('ITEM-3', 'pass');
  assert.equal(cells().review.state, '合格');
  // 設計書の版の記録がない間は、不足がなくても合格とは示さない。
  assert.equal(traceSummary(p, task.id).status, 'skipped');
  p.designChecks = {
    [design.id]: { projectId, specs: { [spec.id]: { version: specVersion(spec) } } },
  };
  assert.equal(traceSummary(p, task.id).status, 'passed');
  // 変更案以下がすべて合格していても、上位の不適合を Tool から隠さない。
  for (const targetId of [plan.id, plan.steps[0].id, task.id]) {
    const target = p.records.find((r) => r.id === targetId);
    const inspection = applyInspection(
      p,
      {
        action: 'select',
        purpose: 'review',
        checklistId: review.id,
        targetId,
        targetHash: digest(JSON.stringify(target)),
      },
      trace,
    );
    const mark = (itemId, status) =>
      applyInspection(
        p,
        {
          action: 'record',
          inspectionId: inspection.id,
          itemId,
          status,
          location: targetId,
          reason: '照合',
        },
        trace,
      );
    mark('ITEM-2', 'fail');
    mark('ITEM-3', 'pass');
    assert.equal(traceSummary(p, task.id).status, 'failed');
    assert.equal(cells().review.state, '失敗');
    mark('ITEM-2', 'pass');
    assert.equal(traceSummary(p, task.id).status, 'passed');
  }
  assert.equal(cells().review.items.length, 4);
  p.traceLinks = [{ column: 'test', targetId: row.id, specId: other.id, planId: plan.id }];
  assert.notEqual(matrix(p).rows[1].cells.test.state, '合格');
  trace.upsertRecord(p, { ...change, id: 'CHANGE-2', status: 'proposed', approvals: [] });
  assert.equal(cells().test.state, '部分');
  assert.equal(cells().review.state, '部分');
  design.content += '変更';
  assert.equal(cells().test.state, '古い結果');
  change.patch = 'changed';
  assert.equal(cells().review.state, '古い結果');
  assert.equal(cells().implementation.state, '古い結果');
});

test('工程の所属と確認記録の ID を照合し、別案件・孤立・重複・古い判定を区別する', (t) => {
  const { repo, aux } = setup(t);
  const { project: p, plan, another, spec } = seed(repo, aux);
  const step = plan.steps[0];
  const index = p.records.find((r) => r.id === step.id);
  const run = {
    id: 'INSPECTION-check',
    purpose: 'review',
    title: '工程確認',
    targetId: step.id,
    targetTitle: step.title,
    targetHash: digest(JSON.stringify(index)),
    specIds: [spec.id],
    items: [{ status: 'fail', reason: '不足', location: step.title }],
  };
  trace.upsertRecord(p, { id: run.id, title: run.title, specIds: run.specIds });
  p.inspections = [run, structuredClone(run)];
  const cell = (id = plan.id) => matrix(p, id).rows[0].cells.review;
  assert.equal(cell().items.length, 1);
  assert.equal(cell('').items.length, 1);
  assert.equal(cell(another.id).state, '未紐付け');
  assert.equal(cell().state, '失敗');
  // 同じ仕様を使う別計画に所属を推定しない。
  p.tasks = [];
  assert.equal(cell().state, '失敗');
  another.steps.push(step);
  assert.equal(cell().state, '未紐付け');
  assert.equal(cell(another.id).state, '未紐付け');
  another.steps.pop();
  step.projectId = 'PROJECT-foreign';
  assert.equal(cell().state, '未紐付け');
  delete step.projectId;
  index.title += ' 改訂';
  assert.equal(cell().state, '古い結果');
  plan.steps = [];
  assert.equal(cell('').state, '未紐付け');
});

test('再生成済みの旧版は履歴に残し、同条件の現行失敗は後続の成功で隠さない', (t) => {
  const { repo, aux } = setup(t);
  const { project: p, plan, design } = seed(repo, aux);
  const { old, generate } = caseHistory(p, design, false);
  const cell = () => matrix(p, plan.id).rows[0].cells.test;
  assert.equal(cell().items.length, 6);
  assert.equal(cell().items.find((i) => i.id === old[0].id).state, '古い結果');
  assert.equal(cell().state, '合格');
  generate(0);
  generate();
  assert.equal(cell().state, '失敗');
  p.testCases[0].input = 7;
  p.testCases.splice(6);
  assert.equal(cell().state, '古い結果');
});

test('所属の違う実行を根拠から除外し、有効な直近の失敗を残す', (t) => {
  const { repo, aux } = setup(t);
  const { project: p, plan, design } = seed(repo, aux);
  const { run } = caseHistory(p, design);
  const view = () => matrix(p, plan.id);
  assert.ok(!JSON.stringify(view()).includes(run.id));
  const row = p.testCases.at(-1);
  row.runs.unshift({ id: 'RUN-local', status: 'failed' });
  for (const invalid of [
    { projectId: null },
    { caseId: 'TEST-other' },
    { changeId: 'CHANGE-other' },
    { deleted: true },
    { deletedAt: 'today' },
  ]) {
    row.runs[1] = { id: run.id, status: 'passed', ...invalid };
    assert.equal(view().rows[0].cells.test.state, '失敗');
    assert.ok(!JSON.stringify(view()).includes(run.id));
  }
});

test('選択差分の失敗は照合値なしなら未実施、対象版や設定が変われば古い結果', (t) => {
  const { repo, aux } = setup(t);
  const { project: p, plan, spec } = seed(repo, aux);
  p.toolSettings = { runner: { image: 'initial' } };
  const change = trace.upsertRecord(p, {
    id: 'CHANGE-selection',
    title: '変更',
    specIds: [spec.id],
    taskId: p.tasks[0].id,
    status: 'proposed',
    resultId: 'RESULT-1',
    patch: 'diff',
    digest: digest('diff'),
    targetVersion: 'v1',
    approvals: [],
    lastTest: { status: 'failed', basis: 'runner', targets: ['next'], patchDigest: digest('part') },
  });
  const state = () => matrix(p, plan.id).rows[0].cells.test.state;
  assert.equal(state(), '未実施');
  const r = change.lastTest;
  r.conditions = digest(
    JSON.stringify([
      p.id,
      p.toolSettings,
      change.id,
      change.taskId,
      change.resultId,
      change.status,
      change.digest,
      change.targetVersion,
      change.targetPaths,
      change.expectedTargets,
      change.approvals,
      r.patchDigest,
      r.targets,
      r.basis,
      r.status,
    ]),
  );
  assert.equal(state(), '失敗');
  change.targetVersion = 'v2';
  assert.equal(state(), '古い結果');
  change.targetVersion = 'v1';
  p.toolSettings.runner.image = 'changed';
  assert.equal(state(), '古い結果');
});

test('観点の追加・変更・削除と再確認を区別し、旧合格を履歴に残す', (t) => {
  const { repo, aux } = setup(t);
  const { project: p, plan } = seed(repo, aux);
  const edit = (body) => applyInspection(p, body, trace);
  const info = { title: '設計確認', purpose: 'review' };
  const table = edit({ action: 'create', ...info, items: [{ text: '保存' }] });
  const update = (items) => edit({ action: 'update', ...info, checklistId: table.id, items });
  const target = p.records.find((r) => r.id === plan.id);
  const judge = (run, status) => {
    for (const item of run.items)
      edit({
        action: 'record',
        inspectionId: run.id,
        itemId: item.id,
        status,
        reason: '確認済み',
        location: '計画',
      });
  };
  const check = (checklistId = table.id, status = 'pass') => {
    const run = edit({
      action: 'select',
      purpose: 'review',
      checklistId,
      targetId: plan.id,
      targetHash: digest(JSON.stringify(target)),
    });
    judge(run, status);
    return run;
  };
  const cell = () => matrix(p, plan.id).rows[0].cells.review;
  check();
  assert.equal(cell().state, '合格');
  // 同じ表で確認し直して適合すれば、以前の不適合を履歴に残して外す。途中の確認では外さない。
  check(table.id, 'fail');
  const again = check();
  assert.equal(cell().state, '合格');
  assert.equal(cell().items.length, 3);
  // 適合の後に以前の記録へ付けた不適合は、同じ内容の付け直しも含めて残す。
  const [, first] = p.inspections;
  judge(first, 'fail');
  assert.equal(cell().state, '失敗');
  judge(again, 'pass');
  assert.equal(cell().state, '合格');
  judge(first, 'pass');
  judge(first, 'fail');
  assert.equal(cell().state, '失敗');
  const last = check();
  assert.equal(cell().state, '合格');
  // 判定の前後が分からない以前の記録は、判定し直すまで不適合を残す。
  delete last.resolved;
  assert.equal(cell().state, '失敗');
  // 判定の日時が残っていれば、判定し直さなくても前後が分かる。
  const sign = (run) => checkSignoffs.record({}, p, run, run.items[0].id);
  for (const run of [p.inspections[1], last]) sign(run);
  assert.equal(cell().state, '合格');
  sign(p.inspections[1]);
  assert.equal(cell().state, '失敗');
  delete p.signoffs;
  judge(last, 'pass');
  assert.equal(cell().state, '合格');
  judge(last, 'fail');
  assert.equal(cell().state, '失敗');
  last.items[0].status = 'pending';
  assert.equal(cell().state, '失敗');
  p.inspections.splice(1);
  update([...table.items, { text: '取消' }]);
  assert.equal(cell().state, '古い結果');
  check();
  assert.equal(cell().state, '合格');
  assert.equal(cell().items.length, 2);
  update([{ ...table.items[0], text: '更新' }, table.items[1]]);
  assert.equal(cell().state, '古い結果');
  update([table.items[0]]);
  assert.equal(cell().state, '古い結果');
  check();
  assert.equal(cell().state, '合格');
  edit({ action: 'delete', checklistId: table.id });
  assert.equal(cell().state, '古い結果');
  assert.equal(cell().items.length, 3);
  // 削除した表では確認し直せない。以後に別の表で全項目が適合すれば外す。
  const other = edit({ action: 'create', ...info, items: [{ text: '別の観点' }] });
  const run = check(other.id, 'fail');
  assert.equal(cell().state, '失敗');
  judge(run, 'pass');
  assert.equal(cell().state, '合格');
  assert.equal(cell().items.length, 4);
  const task = p.tasks.find((row) => row.planId === plan.id);
  const summary = () => traceSummary(p, task.id).details.find((row) => row.startsWith('レビュー'));
  assert.equal(summary(), 'レビュー　合格1件');
  // 表を変更しただけの記録は、ほかの表の適合では外さない。
  const third = edit({ action: 'create', ...info, items: [{ text: '追加' }] });
  check(third.id);
  check(other.id);
  assert.equal(cell().state, '合格');
  third.items[0].text = '変更';
  assert.equal(cell().state, '古い結果');
  assert.equal(summary(), 'レビュー　古い結果1件');
});

test('仕様ごとに設計書の要再確認を示し、版の記録がないだけでは不足にしない', (t) => {
  const { repo, aux } = setup(t);
  const { project: p, spec, other, design } = seed(repo, aux);
  const cell = (id, column = 'basic') => matrix(p).rows.find((r) => r.id === id).cells[column];
  // 版の記録がない古い設計書。不足や失敗には数えない。
  assert.equal(cell(spec.id).state, '版の記録なし');
  assert.equal(cell(spec.id).missing, false);
  assert.match(traceSummary(p, p.tasks[0].id).details.join(' '), /基本設計\s版の記録なし1件/);
  const record = trace.upsertRecord(p, { id: design.id, title: design.title });
  record.specIds = design.specIds = design.sourceIds = [spec.id, other.id];
  p.designChecks = {
    [design.id]: {
      projectId: p.id,
      specs: Object.fromEntries([spec, other].map((s) => [s.id, { version: specVersion(s) }])),
    },
  };
  assert.equal(cell(spec.id).state, '資料あり');
  spec.title = '改題';
  assert.equal(cell(spec.id).state, '資料あり');
  spec.content += '改訂';
  assert.equal(cell(spec.id).state, '要再確認');
  assert.equal(cell(spec.id).missing, true);
  assert.equal(cell(other.id).state, '資料あり');
  // 手動で詳細設計に対応付けた設計書も同じ判定にする。図と混在しても状態を隠さない。
  p.traceLinks = [{ specId: spec.id, column: 'detail', targetId: design.id, planId: '' }];
  assert.equal(cell(spec.id, 'detail').state, '要再確認');
  delete p.designChecks;
  assert.equal(cell(spec.id, 'detail').state, '版の記録なし');
  assert.equal(cell(spec.id, 'detail').missing, false);
});

test('手動登録の変更案は、確認後に関係する資料の本文が変わるとレビューを要再確認とする', (t) => {
  const { repo, aux } = setup(t);
  const { project: p, plan, spec } = seed(repo, aux);
  const change = trace.upsertRecord(p, {
    id: 'CHANGE-1',
    title: '在庫',
    taskId: p.tasks.find((row) => row.planId === plan.id).id,
    planId: plan.id,
    specIds: [spec.id],
    patch: 'diff',
    digest: digest('diff'),
    status: 'proposed',
    approvals: [],
    blocks: [{ file: 'stock.js' }],
  });
  const edit = (body) => applyInspection(p, body, trace);
  const items = [{ text: '保存' }];
  const table = edit({ action: 'create', title: '確認', purpose: 'review', items });
  const check = (status) => {
    const run = edit({
      action: 'select',
      purpose: 'review',
      checklistId: table.id,
      targetId: change.id,
      targetHash: digest(JSON.stringify(change)),
    });
    const itemId = run.items[0].id;
    const record = { action: 'record', inspectionId: run.id, itemId, status };
    return edit({ ...record, location: '1行目', reason: '理由' });
  };
  const cell = () => matrix(p, plan.id).rows[0].cells.review;
  check('fail');
  check('pass');
  assert.equal(cell().state, '合格');
  const doc = p.documents.find((d) => d.id === spec.id);
  const before = doc.content;
  doc.content += ' \r\n';
  assert.equal(cell().state, '合格');
  doc.content = '変わった仕様';
  assert.equal(cell().state, '要再確認');
  assert.equal(cell().missing, true);
  const shown = matrix(p, plan.id).targets.filter((row) => row.column === 'review').at(-1);
  assert.match(shown.evidence, /確認後に変わった資料\s仕様書「/);
  assert.doesNotMatch(traceSummary(p, change.taskId).details.join(), new RegExp(spec.id));
  const last = check('pass');
  assert.equal(cell().state, '合格');
  doc.content = before;
  assert.equal(cell().state, '要再確認');
  // 控えを読めなければ、変わったとは言い切らない。
  const target = () => matrix(p, plan.id).targets.find((row) => row.id === last.id);
  assert.equal(target().unreadable, undefined);
  last.materialsDigest = 'zz';
  assert.equal(cell().state, '要再確認');
  assert.equal(target().unreadable, true);
  assert.match(target().evidence, /確認した資料の控えを読めません/);
});

test('後から付けた不適合は、以前の記録だけが控えた資料が変わっても、対応表に失敗と残す', (t) => {
  const { repo, aux } = setup(t);
  const { project: p, plan, spec } = seed(repo, aux);
  const change = trace.upsertRecord(p, {
    id: 'CHANGE-1',
    title: '在庫',
    taskId: p.tasks.find((row) => row.planId === plan.id).id,
    planId: plan.id,
    specIds: [spec.id],
    patch: 'diff',
    digest: digest('diff'),
    status: 'proposed',
    approvals: [],
    blocks: [{ file: 'stock.js' }],
  });
  const design = { id: 'DESIGN-x', type: 'DESIGN', title: '別', content: '別の設計', specIds: [] };
  p.documents.push(design);
  const edit = (body) => applyInspection(p, body, trace);
  const items = [{ text: '保存' }];
  const table = edit({ action: 'create', title: '確認', purpose: 'review', items });
  const start = () =>
    edit({
      action: 'select',
      purpose: 'review',
      checklistId: table.id,
      targetId: change.id,
      targetHash: digest(JSON.stringify(change)),
    });
  const judge = (run, status) =>
    edit({
      action: 'record',
      inspectionId: run.id,
      itemId: run.items[0].id,
      status,
      location: '1行目',
      reason: '理由',
    });
  const live = p.plans.find((row) => row.id === plan.id);
  live.sourceIds.push(design.id);
  const first = start();
  live.sourceIds.pop();
  const second = start();
  judge(second, 'pass');
  judge(first, 'fail');
  const cell = () => matrix(p, plan.id).rows[0].cells.review;
  assert.equal(cell().state, '失敗');
  design.content = '直した設計';
  assert.equal(cell().state, '失敗');
  assert.equal(cell().items.find((i) => i.id === first.id).state, '失敗');
  judge(second, 'pass');
  assert.equal(cell().state, '合格');
});
