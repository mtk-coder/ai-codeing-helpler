import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { updateProjects } from '../../app/storage/projects.mjs';
import { reviewCase } from '../../app/services/testing/current.mjs';
import { overview } from '../../app/services/inspection/checklists.mjs';
import { phaseGate } from '../../app/services/tasks/phase-gate.mjs';
import { matrix, traceSummary } from '../../app/services/review/traceability.mjs';
import { clear, answer } from './chat-candidates.mjs';
import { start } from './implementation-context.mjs';
import { git } from './review.mjs';

const projectId = 'PROJECT-a';
export const from = Array.from({ length: 40 }, (_, i) => 'line' + i + '\n').join('');
export const to = from
  .replace('line1\n', 'top\n')
  .replace('line20\n', 'middle\n')
  .replace('line38\n', 'end\n');
const evidenceIds = ['E1', 'E2', 'E3', 'E4'];

// 実際の比較・生成・登録を通した変更案に、レビュー、人のセキュリティ確認、自動検査、テストをそろえる。
// autocrlf の案件では、Git が作業ツリーを CRLF で書く状態を再現する。
export async function prepare(
  t,
  { autocrlf = false, disk = '\n', before = from, after = to, reasons = ['先頭', '中央', '末尾'] } = {},
) {
  let patch;
  const app = await start(t, (root) => {
    const file = join(root, 'note.txt');
    const write = (text) => writeFileSync(file, text.replaceAll('\n', disk));
    git(root, 'config', 'core.autocrlf', String(autocrlf));
    write(before);
    git(root, 'add', 'note.txt');
    git(root, '-c', 'user.name=Test', '-c', 'user.email=t@example.test', 'commit', '-qm', 'base');
    write(after);
    patch = git(root, 'diff', '--', 'note.txt');
    write(before);
    git(root, 'add', 'note.txt');
  });
  const edit = (run) => updateProjects(app.c, (db) => void run(db.projects[0]));
  const post = (path, body) => app.ok(path, { projectId, ...body });
  edit((p) => {
    const specs = ['SPEC-a'];
    const plan = { id: 'PLAN-a', title: '計画', specIds: specs, sourceIds: specs, steps: [] };
    p.documents[0].specIds = specs;
    p.plans = [plan];
    p.records.push(plan);
    p.tasks[0].planId = plan.id;
  });
  const design = await post('/api/design', {
    action: 'create',
    type: 'DESIGN',
    title: '保存の設計',
    content: '保存する',
    sourceIds: ['SPEC-a'],
  });
  await app.impact({ targets: [{ file: 'note.txt' }] });
  const extra = { targetPaths: ['note.txt'], sourceIds: ['TASK-a', 'SPEC-a'] };
  const compared = await app.send(extra, {
    ...clear,
    candidates: clear.candidates.map((c) => ({ ...c, evidenceIds })),
  });
  const generate = answer(patch, reasons);
  for (const block of generate.blocks)
    Object.assign(block, { evidenceIds, checks: evidenceIds.map(() => block.checks[0]) });
  const made = await app.send(
    { ...extra, comparisonId: compared.comparisonId, candidateId: 'C1' },
    generate,
  );
  const { status, body: change } = await app.take(made.resultId);
  assert.equal(status, 200, JSON.stringify(change));
  assert.equal(change.blocks.length, reasons.length);
  // 実装の観点表を増やすと候補の根拠が変わるため、実装の用途は変更案と同じ表で確認する。
  const tables = { implementation: app.project().checklists.find((c) => c.id === 'CHECKLIST-a') };
  for (const purpose of ['review', 'security', 'test'])
    tables[purpose] = await post('/api/inspection', {
      action: 'create',
      title: purpose,
      purpose,
      items: [{ text: '範囲を見る' }],
    });
  const inspect = async (purpose) => {
    const { targets } = await app.ok('/api/inspection');
    const run = await post('/api/inspection', {
      action: 'select',
      checklistId: tables[purpose].id,
      purpose,
      targetId: change.id,
      targetHash: targets.find((r) => r.id === change.id).hash,
    });
    return post('/api/inspection', {
      action: 'record',
      inspectionId: run.id,
      itemId: run.items[0].id,
      status: 'pass',
      location: 'note.txt',
      reason: '確認した',
    });
  };
  // 確認とテストを1組ずつ記録する。
  const record = async () => {
    for (const purpose of Object.keys(tables)) await inspect(purpose);
    const pair = { checklistId: tables.test.id, itemId: tables.test.items[0].id };
    const { cases } = await post('/api/testing/generate', {
      changeId: change.id,
      designId: design.id,
      selectedItems: [pair],
      scenarios: [
        {
          title: '保存' + (app.project().testCases?.length ?? 0),
          itemId: pair.itemId,
          input: 1,
          expected: 1,
          steps: ['保存'],
          precondition: '設定',
          kinds: ['unit'],
        },
      ],
    });
    await post('/api/testing/record', { caseId: cases[0].id, actual: 1 });
  };
  const security = await post('/api/security', {
    action: 'create',
    name: '検査',
    items: ['permission'],
  });
  await post('/api/security', {
    action: 'inspect',
    tableId: security.id,
    changeId: change.id,
    blocks: [{ path: 'note.txt', startLine: 1, code: 'top\n' }],
  });
  const current = () => app.project().records.find((r) => r.id === change.id);
  // 確認とテストの記録ごとに、再確認が必要かを返す。
  const stale = () => {
    const project = app.project();
    const cases = project.testCases.map((row) => reviewCase(project, row));
    return [...overview(project).inspections, ...cases].map((r) => r.needsReview);
  };
  const approve = async (count = 1) => {
    const row = current();
    return app.approve(
      row,
      row.blocks.slice(0, count).map((b) => b.id),
    );
  };
  return { app, edit, change, design, record, current, stale, approve };
}

// 承認で変わってよいのは承認の進み具合だけ。確認・テスト・自動検査の根拠はどれも古くしない。
export function verifyKept(f, label) {
  const rows = f.stale();
  assert.ok(rows.length && rows.every((x) => x === false), label + ' ' + rows);
  const project = f.app.project();
  for (const phase of ['レビュー', 'セキュリティ', 'テスト']) {
    const { evidence } = phaseGate(project).find((p) => p.phase === phase);
    const states = evidence.map((e) => e.state);
    assert.ok(states.length && states.every((s) => s === '確認済み'), label + phase + states);
  }
  const { cells } = matrix(project).rows.find((r) => r.id === 'SPEC-a');
  assert.equal(cells.review.state, '合格', label);
  assert.equal(cells.test.state, '合格', label);
  assert.notEqual(cells.implementation.state, '古い結果', label);
  assert.match(traceSummary(project, 'TASK-a').details.join(), /レビュー\s合格1件/, label);
}
