import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { context, changed, snapshot, assertBase, git } from '../../../app/integrations/git.mjs';
import { setup } from '../../helpers/review.mjs';

test('context resolves a nested path and assertBase detects a changed index even with the same status', t => {
  const {repo,file}=setup(t);
  const nested=join(repo,'nested');
  mkdirSync(nested);
  const c=context(nested);
  // Windows の一時ディレクトリは Git が展開する前の 8.3 形式の場合がある。
  assert.equal(realpathSync.native(c.root),realpathSync.native(repo));
  assert.equal(changed(c),'');
  writeFileSync(file,'first\n');
  git(repo,['add','note.txt']);
  const base=snapshot(c);
  assertBase(c,{base});
  writeFileSync(file,'second\n');
  git(repo,['add','note.txt']);
  assert.equal(changed(c),base.status);
  assert.throws(() => assertBase(c,{base}), /変わっています/);
});

test('status and diff show Japanese file names without octal escapes', t => {
  const {repo,file}=setup(t,'設定.txt');
  const c=context(repo);
  writeFileSync(file,'changed\n');
  assert.equal(changed(c),' M 設定.txt');
  assert.match(git(repo,['diff']),/^diff --git a\/設定\.txt b\/設定\.txt$/m);
});

test('assertBase allows commits of the same content but rejects other content, branches and rewritten history', t => {
  const {repo,file}=setup(t);
  const c=context(repo);
  const commit=(...args)=>git(repo,['-c','user.name=Test','-c','user.email=test@example.test','commit','-qm','work',...args]);
  writeFileSync(file,'applied\n');
  writeFileSync(join(repo,'second.txt'),'applied\n');
  git(repo,['add','.']);
  const base=snapshot(c);
  commit('--','note.txt');
  assertBase(c,{base});
  commit();
  assertBase(c,{base});

  const committed=snapshot(c);
  git(repo,['checkout','-qb','other']);
  assert.throws(()=>assertBase(c,{base}),/変わっています/);
  git(repo,['checkout','-q','-']);
  assertBase(c,{base});
  commit('--amend','-m','rewritten');
  assert.throws(()=>assertBase(c,{base:committed}),/変わっています/);
  writeFileSync(file,'unreviewed\n');
  assert.throws(()=>assertBase(c,{base}),/編集後に未ステージ（1 件）\n・「note\.txt」/);
  commit('-a');
  assert.throws(()=>assertBase(c,{base}),/変わっています/);
});

test('一覧が取得の上限を超えるほど多い場合も、読めた範囲から原因と件数を示す', t => {
  const {repo}=setup(t);
  const c=context(repo);
  // 実際に数万件を作らず、長い一覧を返す索引だけの登録で上限を超えさせる。
  const blob=git(repo,['hash-object','-w','note.txt']).trim();
  const name='d'.repeat(190);
  git(repo,['update-index','--index-info'],Array.from({length:45000},(_,i)=>`100644 ${blob} 0\t${name}${i}\n`).join(''));
  writeFileSync(join(repo,'memo.txt'),'x');
  for(const run of [()=>changed(c),()=>snapshot(c)])
    assert.throws(run,error=>error.unsettled&&/（\d+ 件以上）[\s\S]*ほか \d+ 件以上/.test(error.message)&&error.message.length<2500);
});
