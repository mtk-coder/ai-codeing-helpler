import test from 'node:test';
import assert from 'node:assert/strict';
import { checkConsistency } from '../../../../app/services/consistency/check.mjs';

function doc(id, type, content, specIds = [], sourceIds = []) {
  return { id, type, title: id, content, specIds, sourceIds };
}
const project = {
  id: 'p',
  documents: [
    doc('s', 'SPEC', '保存\r\n空欄なら拒否'),
    doc('t', 'SPEC', '別の仕様'),
    doc('f', 'FLOW', '空欄?', [], ['d']),
    doc('q', 'SEQ', 'validate()\nsave()', [], ['f', 'c']),
    doc('c', 'CLASS', 'Form --> Validator', [], ['q']),
    doc('d', 'DESIGN', '保存\n空欄でも保存', ['s', 't']),
    doc('other', 'DESIGN', '対象外', ['t']),
    doc('direct', 'FLOW', '分岐', [], ['s']),
  ],
};
const run = (checks) => checkConsistency(project, { specId: 's', checks });
const rule = { fromId: 's', fromLine: 2, toId: 'd', toLine: 2 };
const code = { path: 'src/save.js', startLine: 20, content: '  save()\nvalidate()\n' };
function compareCode(fromId, fromLine, toLine, sourceText, expected) {
  return { fromId, fromLine, toLine, sourceText, expected, code };
}

test('仕様の直接関連と参照元経由の各図を抽出し、循環や共有設計から別仕様には広げない', () => {
  const { related, uncheckedIds, results } = run();
  assert.deepEqual(
    related.map((d) => d.id),
    ['d', 'direct', 'f', 'q', 'c'],
  );
  assert.deepEqual(related[0].specIds, ['s', 't']);
  assert.deepEqual(related.at(-1).sourceIds, ['q']);
  assert.deepEqual(uncheckedIds, ['s', 'd', 'direct', 'f', 'q', 'c']);
  assert.deepEqual(results, []);
});

test('仕様変更と例外処理の位置、更新案、再確認を区別し資料を変更しない', () => {
  const before = structuredClone(project);
  const {
    results: [diff, match, stale],
  } = run([
    rule,
    { ...rule, fromLine: 1, toLine: 1 },
    { ...rule, sourceText: '以前の条件', expected: '空欄でも保存' },
  ]);
  assert.deepEqual(diff.source, { id: 's', line: 2, text: '空欄なら拒否' });
  assert.deepEqual(diff.target, { id: 'd', line: 2, text: '空欄でも保存' });
  assert.match(diff.suggestion, /空欄なら拒否/);
  assert.equal(match.status, 'match');
  assert.equal(stale.status, 'stale');
  assert.deepEqual(project, before);
});

test('仕様、設計、分岐、呼出順の逆転、クラス関係を実ファイルの行番号で示す', () => {
  const { results } = run([
    compareCode('s', 2, 22, '空欄なら拒否', 'if (!value) return'),
    compareCode('d', 2, 20, '空欄でも保存', 'save()'),
    compareCode('f', 1, 20, '空欄?', 'if (!value) return'),
    compareCode('q', 1, 20),
    compareCode('q', 2, 21),
    compareCode('c', 1, 23, 'Form --> Validator', 'new Validator()'),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    ['missing', 'match', 'different', 'different', 'different', 'missing'],
  );
  assert.deepEqual(results[3].target, { path: code.path, line: 20, text: '  save()' });
  assert.match(results[4].suggestion, /save\(\)/);
  assert.equal(results[5].target.text, null);
});

test('旧根拠が空行になっても有効な比較を続け、再確認だけの資料を未確認に残す', () => {
  const changed = structuredClone(project);
  changed.documents[0].content = '\nB';
  const { results, uncheckedIds } = checkConsistency(changed, {
    specId: 's',
    checks: [
      { ...rule, fromLine: 1, sourceText: 'A', expected: '以前の条件' },
      compareCode('s', 2, 20, 'B', 'save()'),
    ],
  });
  assert.deepEqual(
    results.map((r) => r.status),
    ['stale', 'match'],
  );
  assert.deepEqual(results[0].source, { id: 's', line: 1, text: '' });
  assert.deepEqual(uncheckedIds, ['d', 'direct', 'f', 'q', 'c']);
});

test('削除された末尾行と範囲外の旧根拠は位置を保持して再確認にする', () => {
  const { results, uncheckedIds } = run([
    { ...rule, fromLine: 3, sourceText: '旧末尾' },
    compareCode('q', 7, 20, '旧呼出', 'save()'),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    ['stale', 'stale'],
  );
  assert.deepEqual(results[0].source, { id: 's', line: 3, text: null });
  assert.deepEqual(results[1].source, { id: 'q', line: 7, text: null });
  assert.deepEqual(uncheckedIds, run().uncheckedIds);
});

test('新規の空行・範囲外と旧根拠付きでも不正な行番号は拒否する', () => {
  const changed = structuredClone(project);
  changed.documents[0].content = '  \nB';
  for (const fromLine of [1, 3, 7]) {
    assert.throws(
      () => checkConsistency(changed, { specId: 's', checks: [{ ...rule, fromLine }] }),
      /記述|範囲外/,
    );
  }
  for (const fromLine of [0, -1, 1.5, '2']) {
    assert.throws(() => run([{ ...rule, fromLine, sourceText: 'A' }]), /行番号/);
  }
  for (const sourceText of [' ', 'A\nB', null]) {
    assert.throws(() => run([{ ...rule, fromLine: 7, sourceText }]), /根拠/);
  }
  assert.throws(() => run([{ ...rule, fromLine: 7, sourceText: 'A', toLine: 9 }]), /範囲外/);
});

test('範囲外や無関係な資料、根拠のない変換を拒否する', () => {
  assert.throws(() => checkConsistency(project, { specId: 'd' }), /仕様書/);
  assert.throws(() => run([{ ...rule, toId: 'other' }]), /設計書/);
  assert.throws(() => run([{ ...rule, expected: 'x' }]), /根拠/);
  assert.throws(() => run([compareCode('q', 1, 19)]), /行番号/);
  assert.throws(() => run([compareCode('q', 1, 24)]), /範囲外/);
});
