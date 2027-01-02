import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { updateProjects } from '../../app/storage/projects.mjs';
import { saveRequired } from '../../app/services/design/required-materials.mjs';
import { decide, overview } from '../../app/services/tasks/phase-decisions.mjs';
import { gateSummary, gateTool } from '../../app/services/tasks/phase-gate.mjs';
import { catalog } from '../../app/services/review/tools.mjs';
import { answer } from '../helpers/chat-candidates.mjs';
import { propose, start } from '../helpers/implementation-context.mjs';
import { git } from '../helpers/review.mjs';

const lines = Array.from({ length: 24 }, (_, i) => i + '\n');
const path = 'long.txt';
const patch =
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n` +
  '@@ -1,3 +1,3 @@\n-0\n+new\n 1\n 2\n@@ -22,3 +22,3 @@\n 21\n 22\n-23\n+end\n';
const reason = '目印の理由 甲乙';
const keys = ['requirements', 'design', 'build', 'test'];

// 変更案を作り、レビュー・人のセキュリティ確認・自動検査・テストをすべて済ませた案件。
// manual は、AI を使わずに用意した差分を登録する。
async function checked(t, { manual = false, points = ['範囲を見る'] } = {}) {
  const app = await start(t, (root) => {
    writeFileSync(join(root, path), lines.join(''));
    git(root, 'add', '--', path);
  });
  const { projectId, taskId } = app.ids;
  updateProjects(app.c, (db) => {
    const [p] = db.projects;
    for (const rows of [p.records, p.documents])
      rows.find((row) => row.id === 'DESIGN-z').specIds = ['SPEC-a'];
  });
  await app.impact({ targets: [{ file: path }] });
  const sources = { targetPaths: [path], sourceIds: [taskId, 'SPEC-a'] };
  const register = async () => {
    updateProjects(app.c, (db) => {
      db.projects[0].aiRules.instructions.push({
        id: 'INSTRUCTION-m',
        taskId,
        ai: 'Codex',
        instruction: '変更',
        policy: { allowedPaths: [path], deniedPaths: [], maxFiles: 1, maxLines: 4 },
      });
    });
    return app.ok('/api/implementation/propose', {
      ...app.ids,
      patch,
      instructionId: 'INSTRUCTION-m',
      checklistId: 'CHECKLIST-a',
      annotations: ['先頭', '末尾'].map((text) => ({ reason: text, itemId: 'ITEM-a' })),
    });
  };
  const make = async (request) => {
    if (manual) return register();
    const extra = { ...sources, request };
    const proposals = propose(path);
    for (const row of proposals.candidates) row.evidenceIds = ['E1', 'E2', 'E3', 'E4'];
    const compared = await app.send(extra, proposals);
    assert.equal(compared.status, 'compared', JSON.stringify(compared));
    const value = answer(patch, ['先頭', '末尾']);
    for (const block of value.blocks)
      Object.assign(block, {
        path,
        evidenceIds: ['E1', 'E2', 'E3', 'E4'],
        checks: Array(4).fill(block.checks[0]),
      });
    const made = await app.send(
      { ...extra, comparisonId: compared.comparisonId, candidateId: 'C1' },
      value,
    );
    const { status, body } = await app.take(made.resultId);
    assert.equal(status, 200, JSON.stringify(body));
    return body;
  };
  const post = (url, body) => app.ok(url, { projectId, ...body });
  const tables = {};
  for (const purpose of ['review', 'security', 'test'])
    tables[purpose] = await post('/api/inspection', {
      action: 'create',
      title: purpose,
      purpose,
      items: points.map((text) => ({ text })),
    });
  const inspect = async (purpose, changeId) => {
    const { targets } = await app.ok('/api/inspection');
    const run = await post('/api/inspection', {
      action: 'select',
      checklistId: tables[purpose].id,
      purpose,
      targetId: changeId,
      targetHash: targets.find((row) => row.id === changeId).hash,
    });
    const record = (i, status) =>
      post('/api/inspection', {
        action: 'record',
        inspectionId: run.id,
        itemId: run.items[i].id,
        status,
        location: path,
        reason: '見た結果',
      });
    for (const i of points.keys()) await record(i, 'pass');
    return record;
  };
  const table = await post('/api/security', {
    action: 'create',
    name: '検査',
    items: ['permission'],
  });
  const scan = (changeId, code = 'new') =>
    post('/api/security', {
      action: 'inspect',
      tableId: table.id,
      changeId,
      blocks: [{ path, startLine: 1, code }],
    });
  const change = await make('最初の依頼');
  await inspect('review', change.id);
  await inspect('security', change.id);
  await scan(change.id);
  const { cases } = await post('/api/testing/generate', {
    changeId: change.id,
    designId: 'DESIGN-z',
    selectedItems: [{ checklistId: tables.test.id, itemId: tables.test.items[0].id }],
    scenarios: [
      {
        title: '表示',
        itemId: tables.test.items[0].id,
        input: 1,
        expected: 1,
        steps: ['開く'],
        precondition: 'なし',
        kinds: ['unit'],
      },
    ],
  });
  const execute = (actual = 1) => post('/api/testing/record', { caseId: cases[0].id, actual });
  await execute();

  const bodies = new Map();
  const read = (id) => bodies.get(id);
  const look = () => overview({}, app.project(), read).phases;
  const judge = () => {
    for (const phase of keys) {
      const { shown } = look().find((row) => row.key === phase);
      updateProjects(app.c, (db) =>
        decide(db, db.projects[0], { phase, result: 'done', reason, shown }, ({ id, body }) =>
          bodies.set(id, body),
        ),
      );
    }
  };
  const changed = () =>
    look().flatMap((row) => row.changes.map((item) => row.key + ' ' + item.label + item.text));
  return { app, change, make, inspect, scan, execute, judge, changed };
}

for (const manual of [true, false])
  test(
    (manual ? '登録した差分' : 'AI の変更案') +
      'の承認・却下の記録・やり直しの成功では、変更ありにしない',
    async (t) => {
      const { app, change, inspect, scan, execute, judge, changed } = await checked(t, { manual });
      judge();
      assert.deepEqual(changed(), []);
      const { selectionRevision } = await app.ok('/api/implementation');
      await app.ok('/api/implementation/reject', {
        ...app.ids,
        changeId: change.id,
        digest: change.digest,
        selectionRevision,
      });
      assert.deepEqual(changed(), [], '却下の記録');
      const partial = await app.approve(change, [change.blocks[0].id]);
      assert.equal(partial.body.status, 'proposed', JSON.stringify(partial.body));
      assert.deepEqual(changed(), [], '部分承認');
      // 部分承認の途中で判定した場合も、残りの承認では変わらない。
      judge();
      const applied = await app.approve(partial.body, [partial.body.blocks[0].id]);
      assert.equal(applied.body.status, 'applied', JSON.stringify(applied.body));
      assert.deepEqual(changed(), [], '全承認');
      await execute();
      await inspect('review', change.id);
      await inspect('security', change.id);
      await scan(change.id);
      assert.deepEqual(changed(), [], 'やり直して、また成功');
      await execute(2);
      assert.match(changed().join(), /^test テストケース「.*」テスト：確認済み 1件 → 失敗 1件$/);
      await execute();
      assert.deepEqual(changed(), []);
      // 承認の後に差分を書き換えた場合は、承認の進みと区別して示す。
      const before = structuredClone(app.project().records.find((row) => row.id === change.id));
      const edit = (fields) =>
        updateProjects(app.c, (db) => {
          const { records } = db.projects[0];
          records[records.findIndex((row) => row.id === change.id)] = { ...before, ...fields };
        });
      edit({ instruction: { ...before.instruction, instruction: '別の条件' } });
      assert.match(changed().join(), /build 変更案「.*」内容が変わりました/);
      assert.match(changed().join(), /test 変更案「.*」内容が変わりました/);
      edit({});
      assert.deepEqual(changed(), []);
    },
  );

test('不適合や指摘が残ったまま承認しても変更ありにせず、中身が増えれば示す', async (t) => {
  const { app, change, inspect, scan, judge, changed } = await checked(t, {
    manual: true,
    points: ['範囲を見る', '権限を見る'],
  });
  const review = await inspect('review', change.id);
  const security = await inspect('security', change.id);
  await review(0, 'fail');
  await security(0, 'fail');
  await scan(change.id, 'deleteUser(a)\nx\n');
  judge();
  const partial = await app.approve(change, [change.blocks[0].id]);
  assert.equal(partial.body.status, 'proposed', JSON.stringify(partial.body));
  const applied = await app.approve(partial.body, [partial.body.blocks[0].id]);
  assert.equal(applied.body.status, 'applied', JSON.stringify(applied.body));
  await scan(change.id, 'x\ndeleteUser(a)\n');
  await review(0, 'fail');
  assert.deepEqual(changed(), [], '承認と、同じ結果のやり直し');
  await review(1, 'fail');
  assert.match(changed().join(), /レビュー：不適合の項目が変わりました（1件 → 2件）$/);
  await security(0, 'pass');
  await security(1, 'fail');
  await scan(change.id, 'deleteUser(a)\nx\ndeleteUser(b)\ndeleteUser(c)\n');
  assert.match(
    changed().join(),
    /^build 変更案「.*」レビュー：不適合.*、セキュリティ：指摘候補が変わりました（1件 → 3件）、不適合の項目が変わりました$/,
  );
});

test('未承認の変更案を作り直すと、製造とテストに対象の入れ替わりを示す', async (t) => {
  const { change, make, judge, changed } = await checked(t);
  judge();
  const next = await make('次の依頼');
  assert.notEqual(next.id, change.id);
  const text = changed().join('\n');
  for (const key of ['build', 'test'])
    assert.match(
      text,
      new RegExp(key + ' 変更案.*対象から外れました[^]*' + key + ' 変更案.*加わりました'),
    );
  assert.doesNotMatch(text, /requirements|design/);
});

test('判定・基準の版・必要な資料の記録は、相談・依頼・Tool の結果・要約のどれにも入れない', async (t) => {
  const { app, judge } = await checked(t);
  const project = () => app.project();
  const outputs = async () => {
    const { choices } = await app.ok('/api/ai-rules/instructions?tracked');
    const tools = [];
    const { resultId } = project().aiResults.at(-1);
    for (const tool of catalog)
      tools.push(
        await app.call('/api/implementation/tools/call', {
          name: tool.name,
          arguments: { ...app.ids, resultId },
        }),
      );
    assert.ok(tools.filter((row) => row.status === 200).length >= 5);
    const [, shown] = await app.review({
      request: '送信内容の確認',
      targetPaths: [path],
      sourceIds: ['TASK-a', 'SPEC-a'],
    });
    return [
      JSON.stringify([choices, tools, gateSummary(project()), gateTool(project())]),
      JSON.stringify([shown, app.sent]),
    ];
  };
  const [before] = await outputs();
  updateProjects(app.c, (db) => {
    const [p] = db.projects;
    saveRequired(p, { phase: 'design', title: '目印の資料', documentId: null });
    saveRequired(p, { phase: 'test', title: '目印の資料', documentId: 'SPEC-a' });
  });
  judge();
  updateProjects(app.c, (db) => {
    const [p] = db.projects;
    const { phases, baseline } = overview(db, p, () => null);
    const { shown } = phases.find((row) => row.key === 'design');
    const input = { phase: 'design', result: 'done', reason, shown };
    Object.assign(input, { baseline: { title: '目印の合意', revision: baseline.revision } });
    decide(
      db,
      p,
      input,
      () => {},
      () => {},
    );
  });
  assert.equal(project().baselines.length, 1);
  assert.equal(project().requiredMaterials.length, 2);
  const [after, sent] = await outputs();
  assert.equal(after, before, '記録の前後で Tool と要約の結果が同じ');
  const rows = project().phaseDecisions;
  assert.equal(rows.length, 5);
  for (const text of [after, sent])
    for (const value of [
      reason,
      '目印',
      'NEED-',
      'BASE-',
      ...rows.flatMap((row) => [row.id, row.at]),
    ])
      assert.ok(!text.includes(value));
});
