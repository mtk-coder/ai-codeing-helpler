import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, git } from '../../../helpers/review.mjs';
import { impact, wholeImpact } from '../../../../app/services/review/impact.mjs';
test('separates tracked callers, dependencies, documents and regression tests', (t) => {
  const { repo } = setup(t, 'save.js', "import x from './db.js';\nfunction saveItem(){x()}\n");
  for (const file of ['view.js', 'save.test.js', 'spec.md'])
    writeFileSync(join(repo, file), 'saveItem()');
  git(repo, 'add', '.');
  const c = { root: repo };
  const result = impact(c, [{ file: 'save.js', symbols: ['saveItem'] }]);
  assert.deepEqual(result.features, ['view.js']);
  assert.deepEqual(result.documents, ['spec.md']);
  assert.deepEqual(result.tests, ['save.test.js']);
  assert.ok(result.edges.some((e) => e.to === 'x'));
  assert.ok(result.edges.some((e) => e.to === './db.js'));
  assert.equal(result.risk, '中');
  for (const targets of [[], [{ file: '../x' }], [{ file: 'save.js', symbols: ['*'] }]])
    assert.throws(() => impact(c, targets));
});

test('全ファイル指定は影響を推定せず、未評価の新しい記録を返す', () => {
  const report = wholeImpact();
  assert.deepEqual([report.scope, report.direct, report.risk], ['all', [], '未評価']);
  assert.notEqual(wholeImpact(), report);
});

test('analyzes outgoing imports and calls when git grep finds no references', (t) => {
  const { repo } = setup(t, 'isolated.js', "import f from './helper.js';\nf();\n");
  const result = impact({ root: repo }, [{ file: 'isolated.js', symbols: [] }]);
  assert.deepEqual(result.features, []);
  const planned = impact({ root: repo }, [{ file: 'new/helper.js', newFile: true }]);
  assert.equal(planned.direct[0].newFile, true);
  assert.throws(() => impact({ root: repo }, [{ file: '../bad.js', newFile: true }]));
  assert.deepEqual(
    result.edges.map((e) => [e.to, e.line]),
    [
      ['./helper.js', 1],
      ['f', 2],
    ],
  );
});
