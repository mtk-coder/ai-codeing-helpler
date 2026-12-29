import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fixture } from '../../helpers/ai-provider.mjs';
import {
  snapshotTargets,
  getAiResult,
  listAiResults,
  assertAiResultCurrent,
  assertStoredPolicySafe,
  assertStoredInstructionSafe,
  safeStoredInstructionForDisplay,
} from '../../../app/core/ai-results.mjs';

test('分析と規約の積集合、秘密・バイナリ・版違いを拒否', (t) => {
  const { project, input, file } = fixture(t);
  const read = (paths) => snapshotTargets(project, input.taskId, input.policy, paths);
  for (const path of [
    'blocked.txt',
    '.env',
    'local.txt',
    'binary.txt',
    'config.txt',
    '../note.txt',
    './note.txt',
    'NOTE.txt',
  ])
    assert.throws(() => read([path]));
  assert.throws(() => read([]));
  assert.throws(() => read(['note.txt', 'note.txt']));
  assert.deepEqual(read(['note.txt']).files, [{ path: 'note.txt', text: 'initial\n' }]);
  writeFileSync(file, 'drift');
  assert.throws(() => read(['note.txt']));
});

test('成功結果だけをプロジェクト・タスク単位で参照し、一覧では本文とパスを返さない', () => {
  const row = {
    projectId: 'P',
    taskId: 'T',
    resultId: 'R',
    ai: 'Claude',
    instructionId: 'I',
    analysisId: 'A',
    targetVersion: 'V',
  };
  const project = {
    id: 'P',
    aiRules: {
      instructions: [
        {
          id: 'I',
          taskId: 'T',
          instruction: '変更',
          policy: { allowedPaths: ['a'], deniedPaths: [], maxFiles: 1, maxLines: 2 },
        },
      ],
    },
    aiResults: [
      { ...row, status: 'success', text: '{}', targetPaths: ['a'] },
      { ...row, resultId: 'bad', status: 'unknown', text: 'x' },
    ],
  };
  assert.deepEqual(listAiResults(project, 'T'), [row]);
  assert.deepEqual(listAiResults(project, 'other'), []);
  assert.equal(getAiResult(project, 'bad'), undefined);
  assert.equal(getAiResult({ ...project, id: 'other' }, 'R'), undefined);
  assert.throws(() => assertAiResultCurrent(project, 'R'));
  getAiResult(project, 'R').targetPaths.push('b');
  assert.deepEqual(getAiResult(project, 'R').targetPaths, ['a']);
  project.aiRules.instructions[0].instruction = 'sk-' + 'synthetic-example';
  assert.equal(getAiResult(project, 'R'), undefined);
  assert.deepEqual(listAiResults(project, 'T'), []);
  project.aiRules.instructions.length = 0;
  assert.equal(getAiResult(project, 'R'), undefined);
  assert.deepEqual(listAiResults(project, 'T'), []);
});

test('保存された本文中のタスクIDは一致する定型欄1回だけを区別する', () => {
  const taskId = 'TASK-' + randomUUID();
  const policy = { allowedPaths: ['src/'], deniedPaths: ['.env'], maxFiles: 2, maxLines: 5 };
  const text = '雛形\n\nタスク ' + taskId + ' 編集\n\n変更\n\n規約 標準\n短く';
  const row = { taskId, policy, instruction: text };
  assertStoredInstructionSafe(row);
  const marker = 'sk-' + 'synthetic-value12345';
  for (const instruction of [
    undefined,
    42,
    '',
    marker,
    text + marker,
    text + '\n\nタスク ' + taskId + ' 別件',
    text.replace(taskId, 'TASK-' + randomUUID()),
  ]) {
    const unsafe = { ...row, instruction };
    assert.throws(
      () => assertStoredInstructionSafe(unsafe),
      (e) => !e.message.includes(marker),
    );
    assert.equal(safeStoredInstructionForDisplay(unsafe), null);
  }
});

test('保存済み指示はパスを照合してから複製し、検査不能時も元データや値を返さない', () => {
  const policy = {
    allowedPaths: ['src/'],
    deniedPaths: ['.env', 'credentials.json'],
    maxFiles: 2,
    maxLines: 20,
  };
  const original = { instruction: '変更', policy };
  const copy = safeStoredInstructionForDisplay(original);
  assert.deepEqual(copy, original);
  copy.policy.allowedPaths.push('more/');
  assert.deepEqual(policy.allowedPaths, ['src/']);
  const marker = 'sk-' + 'synthetic-123456789';
  for (const bad of [
    undefined,
    {},
    { ...policy, allowedPaths: [marker] },
    { ...policy, deniedPaths: [marker] },
    { ...policy, allowedPaths: [null] },
    { ...policy, deniedPaths: undefined },
  ]) {
    assert.throws(
      () => assertStoredPolicySafe(bad),
      (error) => !error.message.includes(marker),
    );
    assert.equal(safeStoredInstructionForDisplay({ instruction: marker, policy: bad }), null);
  }
});
