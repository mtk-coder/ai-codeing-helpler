import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overview } from '../../app/services/inspection/checklists.mjs';
import { prepare } from '../helpers/ai-approval.mjs';

function leaves(value, path = []) {
  if (value && typeof value === 'object' && Object.keys(value).length)
    return Object.entries(value).flatMap(([key, row]) => leaves(row, [...path, key]));
  return [path];
}

// 承認の進み具合と、その記録の控えだけ。ここにない値は、1つ変えただけでも古くする。
const progress = [
  /^(expectedTargets|blockedReason|lastTest)/,
  /^base\.(?!ref)/,
  /^(approvals\.\d+\.)?blocks\.\d+\.id$/,
  /^approvals\.\d+\.(pendingBlockIds|appliedAt)/,
];

test('変更案の値を1つずつ変えると、どの用途の確認も同じように古くなる', async (t) => {
  const f = await prepare(t);
  await f.record();
  const kinds = ['review', 'security', 'test', 'implementation'];
  const kept = new Set();
  for (const state of ['未承認', '部分承認', '全承認']) {
    if (state !== '未承認')
      assert.equal((await f.approve(state === '部分承認' ? 1 : 2)).status, 200);
    const project = f.app.project();
    const change = project.records.find((r) => r.id === f.change.id);
    const stale = () =>
      Object.fromEntries(overview(project).inspections.map((r) => [r.purpose, r.needsReview]));
    assert.deepEqual(stale(), Object.fromEntries(kinds.map((k) => [k, false])), state);
    const paths = leaves(change).filter(([key]) => key !== 'id');
    assert.ok(paths.length > 100);
    for (const path of paths) {
      const parent = path.slice(0, -1).reduce((row, key) => row[key], change);
      const key = path.at(-1);
      const saved = parent[key];
      parent[key] = typeof saved === 'number' ? saved + 1 : saved + 'x';
      const result = stale();
      parent[key] = saved;
      const name = path.join('.');
      assert.equal(new Set(Object.values(result)).size, 1, state + ' ' + name);
      if (!result.test) kept.add(name);
    }
  }
  const missed = [...kept].filter((name) => !progress.some((rule) => rule.test(name)));
  assert.deepEqual(missed, []);
});
