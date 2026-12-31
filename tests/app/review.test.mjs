import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setup, planFile, run } from '../helpers/review.mjs';

const script=fileURLToPath(new URL('../../app/review.mjs',import.meta.url));
test('CLI shows usage and returns the correct exit status before opening a repository', () => {
  for(const [args,expected] of [[['--help'],0],[['start'],1],[['unknown','.'],1]]) {
    const result=spawnSync(process.execPath,[script,...args],{encoding:'utf8'});
    assert.equal(result.status,expected);
    assert.match(result.stdout,/Waterfall Dev Assistant/);
    assert.match(result.stdout,/start\|propose\|summary\|serve\|archive/);
  }
});

test('CLI explains invalid input without a stack trace', async t => {
  const {repo,aux}=setup(t);
  const broken=join(aux,'broken.json');
  writeFileSync(broken,'{');
  const utf16=join(aux,'utf16.diff');
  writeFileSync(utf16,Buffer.from('\uFEFFdiff --git a/a b/a\n','utf16le'));
  const used=createServer().listen(0,'127.0.0.1');
  t.after(() => used.close());
  await once(used,'listening');
  const check=(args,expected) => {
    const result=spawnSync(process.execPath,[script,...args],{encoding:'utf8',env:{...process.env,HOME:aux,USERPROFILE:aux},timeout:10000});
    assert.equal(result.status,1);
    assert.match(result.stderr,expected);
    assert.doesNotMatch(result.stderr,/^\s+at /m);
  };
  check(['summary',join(aux,'none')],/Git リポジトリを開けません/);
  check(['start',repo],/計画のファイルを指定/);
  check(['start',repo,broken],/JSON の書式/);
  check(['serve',repo,'abc'],/ポート番号は/);
  check(['serve',repo,String(used.address().port)],/使用中です/);
  run(repo,'start',planFile(aux));
  check(['propose',repo],/工程 ID とパッチ/);
  check(['propose',repo,'prepare'],/パッチのファイルを指定/);
  check(['propose',repo,'prepare',utf16],/UTF-8 ではありません/);
});
