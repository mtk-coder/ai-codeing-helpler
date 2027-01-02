import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { digest } from '../../../app/core/patch.mjs';
import {
  comparable,
  materialsDigest,
  textVersion,
  unsoundDecisions,
} from '../../../app/core/version.mjs';

test('改行コード、行末の空白、末尾の空行だけの違いは同じ版とし、ほかの変更は見落とさない', () => {
  const base = textVersion('受付\n  必須\n\n保存');
  for (const same of [
    '受付\r\n  必須\r\n\r\n保存',
    '受付  \n  必須\t\n \n保存\n\n \n',
    '受付\r  必須\r\r保存',
  ])
    assert.equal(textVersion(same), base);
  for (const other of [
    '受付\n必須\n\n保存',
    '受付\n  必須\n保存',
    '\n受付\n  必須\n\n保存',
    '受付\n  必 須\n\n保存',
  ])
    assert.notEqual(textVersion(other), base);
  // 以前に designChecks へ保存した照合値と同じ計算を保つ。
  assert.equal(base, digest('受付\n  必須\n\n保存'));
  assert.equal(textVersion('\n \n'), digest(''));
  assert.equal(comparable('受付 \r\n  必須\r\n\r\n'), '受付\n  必須');
});

test('空行が続く本文でも、時間が本文の長さに比例する', () => {
  const start = performance.now();
  textVersion('\n'.repeat(400000) + '本文');
  assert.ok(performance.now() - start < 3000);
});

test('資料の版の一覧を読めない判定を数え、配列でない記録も読めないとする', () => {
  const materials = { 'SPEC-a': textVersion('a') };
  const sound = { materials, materialsDigest: materialsDigest(materials) };
  assert.equal(unsoundDecisions([]), 0);
  assert.equal(unsoundDecisions([sound]), 0);
  assert.equal(unsoundDecisions([{ ...sound, materials: {} }, sound, null]), 2);
  for (const broken of [sound, null, 'x', 1]) assert.equal(unsoundDecisions(broken), 1);
});
