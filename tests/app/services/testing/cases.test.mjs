import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTest,
  evaluate,
  generateCases,
  testSource,
} from '../../../../app/services/testing/cases.mjs';

test('生成した ES モジュールで引用符や改行をデータのまま検証する', async () => {
  const input = JSON.parse('{"__proto__":"値"}');
  input.message = "'; throw Error(); //\n";
  const source = testSource({ input, expected: input });
  const { default: verify } = await import(
    'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
  );
  assert.deepEqual(await verify((value) => value), input);
  await assert.rejects(
    verify(() => null),
    assert.AssertionError,
  );
});

const items = [{ id: 'empty', text: '保存回数' }];
const scenario = {
  title: '空欄',
  precondition: '設定画面',
  input: { name: '' },
  steps: ['保存'],
  expected: { calls: 0 },
  itemId: 'empty',
  kinds: ['unit', 'integration', 'regression'],
};

test('3種別に展開し、前提と観点を保持して独立した実行関数を生成する', async () => {
  const cases = generateCases([scenario], items);
  assert.deepEqual(
    cases.map((c) => c.kind),
    scenario.kinds,
  );
  for (const c of cases) {
    assert.equal(c.precondition, scenario.precondition);
    assert.deepEqual(c.steps, ['保存', '保存回数 を確認する']);
    assert.equal(c.status, 'pending');
    const run = buildTest(c, async (input) => {
      const calls = input.name.trim() ? 1 : 0;
      input.name = 'changed';
      return { calls };
    });
    assert.equal((await run()).status, 'passed');
    assert.equal(c.input.name, '');
  }
});

test('実測差の位置、型、欠落、余分な項目、例外を区別する', async () => {
  const result = evaluate({ expected: [{ calls: 0, ok: false }] }, [{ calls: '0', error: null }]);
  assert.deepEqual(result.diff, [
    { path: ['0', 'calls'], expected: 0, actual: '0' },
    { path: ['0', 'ok'], expected: false, missing: true },
    { path: ['0', 'error'], unexpected: true, actual: null },
  ]);
  assert.match(result.cause, /型/);
  assert.match(evaluate(scenario, {}).cause, /過不足/);
  assert.equal(evaluate({ expected: null }, null).status, 'passed');
  const failed = await buildTest(scenario, () => {
    throw Error('例外');
  })();
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, '例外');
  assert.ok(failed.suggestion);
});

test('不明な観点、種別、空手順、期待値漏れ、保存不能な値を拒否する', () => {
  for (const patch of [
    { itemId: '?' },
    { kinds: ['e2e'] },
    { kinds: [] },
    { steps: [] },
    { expected: undefined },
    { input: NaN },
  ]) {
    assert.throws(() => generateCases([{ ...scenario, ...patch }], items));
  }
  assert.throws(() => evaluate(scenario, undefined));
});
