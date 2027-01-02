import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../../app/core/patch.mjs';
import { prepare, to, verifyKept } from '../helpers/ai-approval.mjs';

for (const [name, steps] of [
  ['一括承認', [3]],
  ['部分承認を重ねる場合', [1, 1, 1]],
])
  test('AI の変更案の' + name + 'でも、確認・検査・テストの結果を維持する', async (t) => {
    const f = await prepare(t);
    await f.record();
    verifyKept(f, '承認前');
    for (const count of steps) {
      const { status, body } = await f.approve(count);
      assert.equal(status, 200, JSON.stringify(body));
      verifyKept(f, '承認' + body.approvals.length);
      // 途中から始めた記録も、次の承認の後まで維持する。
      if (body.status === 'proposed') await f.record();
    }
    assert.equal(f.current().status, 'applied');
    assert.equal(readFileSync(join(f.app.root, 'note.txt'), 'utf8'), to);

    // 差分・対象・説明・指示・条件が本当に変わった場合は、すべて古くする。
    const saved = f.app.project();
    for (const change of [
      (r) => {
        r.patch = r.patch.replace(/^\+(top|end)$/m, '+other');
        r.digest = r.approvals.at(-1).digest = digest(r.patch);
      },
      (r) => void (r.targetPaths = ['other.txt']),
      (r) => void (r.targetVersion = 'other'),
      (r) => void (r.instruction.instruction = '別の指示'),
      (r) => void (r.checklist.items[0].text = '別の観点'),
      (r) => void (r.impact.id = 'IMPACT-other'),
      (r) => void (r.status = 'superseded'),
    ]) {
      f.edit((p) => change(p.records.find((r) => r.id === f.change.id)));
      assert.ok(f.stale().every(Boolean), String(change));
      f.edit((p) => Object.assign(p, structuredClone(saved)));
    }
    verifyKept(f, '元に戻した後');
    // 観点表と設計は、それを根拠にした記録だけを古くする。設計は、変更案のブロックの根拠にも使っている。
    const table = (purpose) => (p) =>
      void (p.checklists.find((c) => c.purpose === purpose).items[0].text = '別の観点');
    for (const [expected, change] of [
      [['review'], table('review')],
      [['security'], table('security')],
      [['test', 'case'], table('test')],
      [['implementation'], table('implementation')],
      [
        ['review', 'security', 'test', 'implementation', 'case'],
        (p) => void (p.documents.find((d) => d.id === f.design.id).content = '別の設計'),
      ],
      // 同じ仕様を持つだけで根拠に使っていない設計書では、どれも古くしない。
      [
        [],
        (p) => void p.documents.push({ ...p.documents.find((d) => d.id === f.design.id), id: 'DESIGN-z' }),
      ],
    ]) {
      f.edit(change);
      const { inspections, testCases } = f.app.project();
      const kinds = [...inspections.map((r) => r.purpose), ...testCases.map(() => 'case')];
      assert.deepEqual(
        f.stale(),
        kinds.map((k) => expected.includes(k)),
        String(change),
      );
      f.edit((p) => Object.assign(p, structuredClone(saved)));
    }
  });
