import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { start } from '../../../../app/services/review/start.mjs';
import { context } from '../../../../app/integrations/git.mjs';
import { state } from '../../../../app/storage/state.mjs';
import { setup, planFile } from '../../../helpers/review.mjs';

test('start validates step IDs before saving and captures the matching Markdown', t => {
  const {repo,aux}=setup(t);
  const c=context(repo);
  assert.throws(() => start(c,planFile(aux,['one','one'])), /工程ID/);
  assert.equal(state(c),null);
  writeFileSync(join(aux,'plan.md'),'# 説明\n');
  const path=planFile(aux);
  assert.equal(start(c,path),'計画');
  const plan=state(c);
  assert.equal(plan.description,'# 説明');
  assert.deepEqual(plan.steps.map(s=>[s.position,s.status]),[[1,'waiting'],[2,'waiting']]);
  assert.throws(() => start(c,path), /計画が存在/);
});
