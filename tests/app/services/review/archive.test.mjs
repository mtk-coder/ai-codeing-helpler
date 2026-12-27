import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { archive } from '../../../../app/services/review/archive.mjs';
import { start } from '../../../../app/services/review/start.mjs';
import { context } from '../../../../app/integrations/git.mjs';
import { state } from '../../../../app/storage/state.mjs';
import { setup, planFile } from '../../../helpers/review.mjs';

test('archive preserves an unfinished plan only when explicitly requested', t => {
  const {repo,aux}=setup(t);
  const c=context(repo);
  assert.throws(() => archive(c), /計画がありません/);
  start(c,planFile(aux));
  const before=state(c);
  assert.throws(() => archive(c), /未適用/);
  assert.deepEqual(state(c),before);
  const path=archive(c,true);
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),before);
  assert.equal(state(c),null);
});
