import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readInput } from '../../../app/core/input.mjs';

test('readInput explains missing arguments, missing files and folders', t => {
  const dir=mkdtempSync(join(tmpdir(),'review-input-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'plan.json');
  assert.throws(() => readInput(undefined,'計画'), /計画のファイルを指定/);
  assert.throws(() => readInput(file,'計画'), /見つかりません: .*plan\.json/);
  assert.throws(() => readInput(dir,'計画'), /フォルダが指定/);
  writeFileSync(file,'内容');
  assert.equal(readInput(file,'計画').toString('utf8'),'内容');
});
