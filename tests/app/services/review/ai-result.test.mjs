import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkFunction,
  parseResponse,
  expectedTargets,
} from '../../../../app/services/review/ai-result.mjs';
import { setup } from '../../../helpers/review.mjs';
import { digest } from '../../../../app/core/patch.mjs';

test('AI 応答は厳密な JSON と実パス・指定行の一致が必要', (t) => {
  const { repo } = setup(t);
  const patch =
    'diff --git a/note.txt b/note.txt\n--- a/note.txt\n+++ b/note.txt\n@@ -1 +1 @@\n-initial\n+next\n';
  const data = { patch, blocks: [{ reason: '説明: "A"' }] };
  const text = JSON.stringify(data);
  assert.deepEqual(parseResponse(text), data);
  for (const raw of [
    '{}',
    '[',
    text.replace('{', '{"patch":"",'),
    JSON.stringify({ ...data, command: 'echo' }),
    JSON.stringify({ ...data, blocks: [{ reason: '説明', itemId: 'fake' }] }),
  ])
    assert.throws(() => parseResponse(raw));
  const check = (p) => expectedTargets(repo, ['note.txt'], p, [{ path: 'note.txt' }]);
  assert.deepEqual(check(patch), [digest('next\n')]);
  for (const bad of [
    patch + 'extra\n',
    patch.replace('+++ b/note', '+++ b/else'),
    patch.replace('-1', '-3'),
    patch.replace('initial', 'old'),
    patch + patch,
  ])
    assert.throws(() => check(bad));
});

test('関数範囲は同一行の別関数・宣言・入れ子・不明な構文も拒否する', () => {
  const original = 'export function a(){return 1;} function b(){return 2;}';
  const check = (next) => checkFunction(original, next, ['a']);
  assert.doesNotThrow(() => check(original.replace('1', '3')));
  for (const next of [
    original.replace('2', '3'),
    original.replace('a()', 'a(x)'),
    original.replace('return 1;', 'function f(){}'),
    original.replace('return 1;', 'return ('),
  ])
    assert.throws(() => check(next));
});
