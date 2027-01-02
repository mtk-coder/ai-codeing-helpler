import test from 'node:test';
import assert from 'node:assert/strict';
import {
  catalog,
  optionalTools,
  settings,
  requireAvailable,
  requireTool,
} from '../../../../app/services/review/tools.mjs';
test('全 Tool の独立した設定と実行条件を検査し、任意コマンドを保存しない', () => {
  const task = { id: 'TASK-a', specIds: ['S'] };
  const project = { id: 'A', tasks: [task] };
  const db = { activeProjectId: 'A', projects: [project], selectionRevision: 0 };
  assert.equal(new Set(catalog.map((t) => t.name)).size, catalog.length);
  assert.equal(catalog.filter(t => t.requirement !== '任意').length, 12);
  const optional = ['analyze_spec_change', 'check_traceability', 'check_phase_gate', 'suggest_next_task'];
  assert.deepEqual(new Set(optionalTools), new Set(optional));
  assert.equal(catalog.length, 16);
  const gate = catalog.find((tool) => tool.name === 'check_phase_gate');
  assert.match(gate.detail, /非機能要件は含みません/);
  for (const tool of catalog) {
    const initial = settings(db);
    assert.deepEqual(initial.disabled, []);
    assert.ok(
      tool.inputSchema.additionalProperties === false &&
        tool.outputSchema.additionalProperties === false,
    );
    const off = settings(db, { ...initial, disabled: [tool.name] });
    assert.throws(() => requireTool(project, tool.name));
    if (tool.requirement === '必須') assert.throws(() => requireAvailable(project, task));
    else requireAvailable(project, task);
    assert.throws(() => settings(db, initial));
    settings(db, { ...off, disabled: [] });
    requireAvailable(project, task);
  }
  const allOptionalOff = settings(db, { ...settings(db), disabled: optional });
  requireAvailable(project, task);
  for (const name of optional) assert.throws(() => requireTool(project, name));
  settings(db, { ...allOptionalOff, disabled: [] });
  for (const testCase of [
    { command: 'npm test' },
    { exportName: 'f', input: 1, expected: 1, path: '../x' },
    { exportName: 'f', input: 1, expected: 1, path: 'x', command: 'sh' },
    { exportName: 'f', input: 'secret=x', expected: 1, path: 'x' },
  ])
    assert.throws(() =>
      settings(db, { ...settings(db), tests: [{ taskId: task.id, ...testCase }] }),
    );
  settings(db, {
    ...settings(db),
    disabled: ['run_tests'],
    tests: [{ taskId: task.id, exportName: 'double', input: 3, expected: 6, path: 'x' }],
  });
  assert.throws(() => requireAvailable(project, task));
});
