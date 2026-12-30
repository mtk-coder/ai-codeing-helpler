import { spawnSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  renameSync,
  existsSync,
} from 'node:fs';
import { setup } from '../../helpers/review.mjs';
import { context } from '../../../app/integrations/git.mjs';
import { attachments } from '../../../app/server/attachments.mjs';
import { change } from '../../../app/services/projects/registry.mjs';
import {
  openRegistry,
  moveRegistry,
  readProjects,
  updateProjects,
} from '../../../app/storage/projects.mjs';
import { locked } from '../../../app/storage/state.mjs';
import { destination } from '../../../app/storage/sqlite.mjs';

test('旧ホームと旧Gitを一括移行し、原本・選択・世代・参照・添付を再試行後も保持', async (t) => {
  const { repo, aux } = setup(t);
  const git = context(repo),
    home = { dir: join(aux, '.coding-change-review'), root: null };
  for (const [c, directory] of [
    [home, aux],
    [git, repo],
  ])
    updateProjects(c, (db) => change(db, { action: 'create', directory, name: '旧案件' }));
  const id = readProjects(git).activeProjectId;
  const url = new URL(
    'http://localhost/?projectId=' + id + '&kind=rule&action=upload&name=test.md',
  );
  const item = await attachments(git, url, Buffer.from('原本'));
  const file = join(git.dir, 'projects.json');
  const before = readFileSync(file);
  const c = openRegistry(git, aux);
  const db = readProjects(c);
  assert.deepEqual(db.projects, [...readProjects(home).projects, ...readProjects(git).projects]);
  assert.equal(db.activeProjectId, readProjects(home).activeProjectId);
  assert.equal(db.selectionRevision, 1);
  assert.deepEqual(readProjects(openRegistry(git, aux)), db);
  assert.equal(readdirSync(home.dir).filter((n) => n.startsWith('backup-')).length, 2);
  assert.deepEqual(readFileSync(file), before);
  updateProjects(c, (db) => change(db, { action: 'switch', id }));
  url.searchParams.set('action', 'download');
  url.searchParams.set('id', item.id);
  assert.equal((await attachments(c, url)).toString(), '原本');
  writeFileSync(file, Buffer.concat([before, Buffer.from(' ')]));
  assert.throws(() => openRegistry(git, aux), /移行済み/);
  assert.equal(readProjects(c).selectionRevision, 2);
});

test('競合、中断、認証秘密と破損で確定済みの正本を変更しない', (t) => {
  const { repo, aux } = setup(t);
  const c = openRegistry(null, aux);
  updateProjects(c, (db) => change(db, { action: 'create', directory: repo, name: '現行' }));
  const db = readProjects(c);
  locked(c, () => assert.throws(() => updateProjects(c, () => {}), /別の操作中/));
  assert.throws(
    () =>
      updateProjects(c, (d) => {
        d.projects = [];
        throw new Error('中断');
      }),
    /中断/,
  );
  assert.throws(
    () =>
      updateProjects(c, (d) => {
        d.projects[0].defaults.apiKey = 'dummy';
      }),
    /認証情報/,
  );
  const git = context(repo);
  updateProjects(git, (d) => change(d, { action: 'create', directory: repo, name: '衝突' }));
  assert.throws(() => openRegistry(git, aux), /重複/);
  assert.deepEqual(readProjects(c), db);
  const folder = join(aux, 'new');
  mkdirSync(folder);
  const path = destination(folder);
  writeFileSync(path, 'keep');
  assert.throws(() => moveRegistry(c, path));
  assert.equal(readFileSync(path, 'utf8'), 'keep');
  renameSync(c.sqlite, c.sqlite + '.old');
  assert.throws(() => openRegistry(null, aux), /復旧/);
  assert.equal(existsSync(c.sqlite), false);
  writeFileSync(c.sqlite, 'broken');
  assert.throws(() => openRegistry(null, aux), /復旧/);
  assert.equal(readFileSync(c.sqlite, 'utf8'), 'broken');
});

test('旧形式の破損・参照切れを空の正本として公開せず、是正後に再試行できる', (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  updateProjects(c, (d) => change(d, { action: 'create', directory: repo, name: '旧' }));
  const db = readProjects(c);
  const file = join(c.dir, 'projects.json');
  const original = readFileSync(file);
  db.projects[0].links.push({ fromId: 'SPEC-x', toId: 'TASK-y' });
  for (const invalid of ['{', JSON.stringify(db)]) {
    writeFileSync(file, invalid);
    assert.throws(() => openRegistry(c, aux), /復旧/);
    assert.equal(existsSync(join(aux, '.coding-change-review', 'projects.sqlite')), false);
  }
  writeFileSync(file, original);
  assert.equal(readProjects(openRegistry(c, aux)).projects.length, 1);
});

test('別プロセスが移行トランザクションの途中で終了しても再実行で一度だけ取り込む', (t) => {
  const { repo, aux } = setup(t);
  const c = context(repo);
  const prior = openRegistry(null, aux);
  updateProjects(c, (d) => change(d, { action: 'create', directory: repo, name: '移行' }));
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
   import {registry} from '${new URL('../../../app/storage/sqlite.mjs', import.meta.url).href}';
   import {context} from '${new URL('../../../app/integrations/git.mjs', import.meta.url).href}';
   let count=0;
   registry(context(process.argv[1]),db=>{if(db.projects.length && ++count===3)process.exit(71);});
 `,
      repo,
    ],
    { env: { ...process.env, HOME: aux, USERPROFILE: aux } },
  );
  assert.equal(child.status, 71);
  assert.equal(readProjects(prior).projects.length, 0);
  for (let i = 0; i < 2; i++) assert.equal(readProjects(openRegistry(c, aux)).projects.length, 1);
});

test('コピー中の強制終了で元を維持し、切替後の消失時にも既定 DB に戻さない', (t) => {
  const { aux } = setup(t);
  const c = openRegistry(null, aux);
  const folder = join(aux, 'incomplete'),
    next = join(aux, 'done');
  mkdirSync(folder);
  mkdirSync(next);
  const config = join(c.dir, 'storage.json'),
    before = readFileSync(config),
    bytes = readFileSync(c.sqlite);
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
   import {registry,relocate,destination} from '${new URL('../../../app/storage/sqlite.mjs', import.meta.url).href}';
   const c=registry(null,()=>{});
   relocate(c,destination(process.argv[1]),()=>process.exit(72));
 `,
      folder,
    ],
    { env: { ...process.env, HOME: aux, USERPROFILE: aux } },
  );
  assert.equal(child.status, 72);
  assert.deepEqual(readFileSync(config), before);
  assert.deepEqual(readFileSync(c.sqlite), bytes);
  assert.equal(existsSync(join(folder, 'projects.sqlite')), false);
  const current = openRegistry(null, aux);
  const path = destination(next);
  moveRegistry(current, path);
  renameSync(path, path + '.safe');
  assert.throws(() => openRegistry(null, aux), /復旧/);
  assert.equal(existsSync(path), false);
  assert.deepEqual(readFileSync(c.sqlite), bytes);
  renameSync(path + '.safe', path);
  assert.equal(openRegistry(null, aux).sqlite, path);
  renameSync(config, config + '.safe');
  assert.throws(() => openRegistry(null, aux), /復旧/);
});
