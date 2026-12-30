import test from 'node:test';
import assert from 'node:assert/strict';
import { selection, resolveRules } from '../../../../app/services/ai-rules/instructions.mjs';

test('規約の明示的な空配列と未指定を各階層で区別する', () => {
  const project = { defaults: { ruleIds: ['a'] }, tasks: [{ id: 'task', ruleIds: [] }] };
  assert.deepEqual(selection(project, 'other'), { ruleSource: 'project', ruleIds: ['a'] });
  assert.deepEqual(selection(project, 'task'), { ruleSource: 'task', ruleIds: [] });
  assert.deepEqual(selection(project, 'other', { ruleIds: [] }), {
    ruleSource: 'manual',
    ruleIds: [],
  });
});

test('規約の指定順を維持し、不明・重複 ID は一部だけ採用しない', () => {
  const rules = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(resolveRules({ rules }, ['b', 'a']), [rules[1], rules[0]]);
  assert.throws(() => resolveRules({ rules }, ['a', 'a']), /重複/);
  assert.throws(() => resolveRules({ rules }, ['a', 'c']), /ありません/);
});
