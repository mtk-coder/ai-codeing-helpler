import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { state, save, locked, next } from '../../../app/storage/state.mjs';

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'review-state-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'data');
  return {root,dir,file:join(dir,'state.json')};
}

test('state reads the saved plan only for its original working tree', t => {
  const c=fixture(t);
  const plan={root:c.root,version:1,steps:[{status:'applied'},{status:'proposed'}]};
  assert.equal(state(c),null);
  locked(c,() => save(c,plan));
  assert.deepEqual(state(c),plan);
  assert.equal(next(plan),plan.steps[1]);
  assert.throws(() => state({...c,root:'other'}), /作業ツリー/);
});

test('locked rejects concurrent writes and releases the lock after errors', t => {
  const c=fixture(t);
  assert.throws(() => locked(c,() => locked(c,() => {})), /別の操作中/);
  assert.equal(locked(c,() => 'ready'),'ready');
});

test('locked recovers a lock left by a finished process but keeps unreadable locks', t => {
  const c=fixture(t);
  const lock=join(c.dir,'write.lock');
  mkdirSync(c.dir,{recursive:true});
  const {pid}=spawnSync(process.execPath,['-e','']);
  writeFileSync(lock,String(pid));
  assert.equal(locked(c,() => 'recovered'),'recovered');
  assert.deepEqual(readdirSync(c.dir),[]);
  writeFileSync(lock,'');
  assert.throws(() => locked(c,() => {}), /write\.lock/);
  assert.equal(existsSync(lock),true);
});
