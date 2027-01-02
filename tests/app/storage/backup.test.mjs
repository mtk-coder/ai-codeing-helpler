import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { setup } from '../../helpers/review.mjs';
import { context } from '../../../app/integrations/git.mjs';
import { change } from '../../../app/services/projects/registry.mjs';
import { inspectFolder } from '../../../app/storage/backup.mjs';
import { listVersions, readVersion } from '../../../app/storage/versions.mjs';
import {
  destination,
  original,
  originals,
  storeOriginal,
  transaction,
} from '../../../app/storage/sqlite.mjs';
import {
  backupRegistry,
  moveRegistry,
  openRegistry,
  readProjects,
  updateProjects,
} from '../../../app/storage/projects.mjs';

const at = new Date(2027, 0, 2, 3, 4, 5);
const name = '案件の控え-20270102-030405';

function attach(c, text, kind = 'rule') {
  transaction(
    c,
    (sql, db) => {
      const bytes = Buffer.from(text);
      const [p] = db.projects;
      const id = randomUUID();
      storeOriginal(
        sql,
        { id, projectId: p.id, kind, ownerId: null, name: '原本.md', size: bytes.length },
        bytes,
      );
    },
    true,
  );
}
function prepare(t) {
  const { repo, aux } = setup(t);
  const home = realpathSync(aux);
  const c = openRegistry(null, home);
  updateProjects(c, (db) => change(db, { action: 'create', directory: repo, name: '合成案件' }));
  attach(c, '添付の本文');
  const folder = join(home, '控え置き場');
  mkdirSync(folder);
  return { repo, home, c, folder };
}
const files = (c) =>
  transaction(c, (sql, db) =>
    db.projects.flatMap((p) => originals(sql, p.id).map((i) => String(original(sql, i)))),
  );

test('控えを作って開き直し、日時・場所・大きさを返す。元の記録と設定は変えない', (t) => {
  const { c, folder } = prepare(t);
  const before = readFileSync(c.sqlite);
  const config = readFileSync(join(c.dir, 'storage.json'));
  const result = backupRegistry(c, folder, { now: () => at, guide: '戻し方の本文' });
  assert.equal(result.path, join(folder, name));
  assert.equal(result.createdAt, at.toISOString());
  assert.equal(result.projects, 1);
  assert.equal(result.attachments, 1);
  assert.deepEqual(readdirSync(folder), [name]);
  assert.deepEqual(readdirSync(result.path).sort(), ['projects.sqlite', '戻し方.txt']);
  assert.equal(readFileSync(join(result.path, '戻し方.txt'), 'utf8'), '戻し方の本文');
  const file = join(result.path, 'projects.sqlite');
  assert.equal(result.bytes, readFileSync(file).length);
  const sql = new DatabaseSync(file, { readOnly: true });
  const body = JSON.parse(sql.prepare('SELECT body FROM registry').get().body);
  sql.close();
  assert.deepEqual(body, readProjects(c));
  assert.deepEqual(readFileSync(c.sqlite), before);
  assert.deepEqual(readFileSync(join(c.dir, 'storage.json')), config);
});

test('別の接続が書き込みの途中でも、確定済みの1時点だけを控える', (t) => {
  const { c, folder } = prepare(t);
  const writer = new DatabaseSync(c.sqlite);
  try {
    writer.exec("BEGIN IMMEDIATE; UPDATE registry SET digest='書きかけ'; DELETE FROM originals");
    assert.equal(backupRegistry(c, folder).attachments, 1);
    writer.exec('ROLLBACK');
  } finally {
    // 一時フォルダの削除より先に閉じる。
    writer.close();
  }
  assert.deepEqual(files(c), ['添付の本文']);
});

test('別プロセスが更新を続けていても、登録簿と添付の組がそろう', async (t) => {
  const { c, folder } = prepare(t);
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
   import {transaction,storeOriginal,put} from '${new URL('../../../app/storage/sqlite.mjs', import.meta.url).href}';
   import {randomUUID} from 'node:crypto';
   const c=JSON.parse(process.argv[1]);
   for(let n=2;;){
    try{transaction(c,(sql,db)=>{
     const [p]=db.projects;
     const bytes=Buffer.alloc(200000,n%256);
     storeOriginal(sql,{id:randomUUID(),projectId:p.id,kind:'rule',ownerId:null,name:'a.md',size:bytes.length},bytes);
     p.name=String(n);
     put(sql,c.storeId,db);
    },true);if(n===2)console.log('ready');n++;}catch(e){if(e.errcode!==5)throw e;}
    await new Promise(r=>setTimeout(r,5));
   }`,
      JSON.stringify(c),
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const exit = once(child, 'exit');
  await once(child.stdout, 'data');
  const counts = [];
  try {
    for (let i = 0; i < 4; i++) {
      const result = backupRegistry(c, folder, {
        now: () => new Date(at.getTime() + i * 1000),
        inspect: (db) => db.projects[0].name,
      });
      assert.equal(String(result.attachments), result.inspected);
      counts.push(result.attachments);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  } finally {
    child.kill();
    await exit;
  }
  assert.ok(counts.at(-1) > counts[0], '控えの間も更新が進む ' + counts);
});

test('同じ名前のフォルダやファイルがあれば中身に触れず止め、以前の控えも残す', (t) => {
  const { c, folder } = prepare(t);
  const first = backupRegistry(c, folder, { now: () => at });
  const kept = readFileSync(join(first.path, 'projects.sqlite'));
  attach(c, '追加');
  assert.throws(
    () => backupRegistry(c, folder, { now: () => at }),
    /同じ名前.*元の記録と以前の控えは変えていません/,
  );
  assert.deepEqual(readFileSync(join(first.path, 'projects.sqlite')), kept);
  const other = join(folder, '別');
  mkdirSync(other);
  writeFileSync(join(other, name), '利用者のファイル');
  assert.throws(() => backupRegistry(c, other, { now: () => at }), /同じ名前/);
  assert.equal(readFileSync(join(other, name), 'utf8'), '利用者のファイル');
  assert.deepEqual(readdirSync(other), [name]);
  // 作成中に同じ名前が現れた場合も置き換えない。
  const late = join(folder, '後から');
  mkdirSync(late);
  assert.throws(
    () =>
      backupRegistry(c, late, {
        now: () => at,
        inspect: () => writeFileSync(join(late, name), '後から来たファイル'),
      }),
    /同じ名前/,
  );
  assert.equal(readFileSync(join(late, name), 'utf8'), '後から来たファイル');
  assert.deepEqual(readdirSync(late), [name]);
});

test('フォルダなし、相対パス、ファイル、保存先の中は理由を示して止める', (t) => {
  const { c, folder, home } = prepare(t);
  const file = join(folder, 'a.txt');
  writeFileSync(file, 'keep');
  for (const [path, message] of [
    [join(folder, 'なし'), /フォルダが見つかりません/],
    ['相対', /絶対パス/],
    ['', /絶対パス/],
    [undefined, /絶対パス/],
    [file, /フォルダが見つかりません/],
    [c.dir, /今の保存先の中/],
  ]) {
    assert.throws(() => inspectFolder(c, path), message);
    assert.throws(() => backupRegistry(c, path), message);
  }
  assert.equal(existsSync(join(folder, 'なし')), false);
  const moved = join(home, '専用');
  mkdirSync(moved);
  moveRegistry(c, destination(moved));
  const current = openRegistry(null, home);
  mkdirSync(join(moved, '中'));
  assert.throws(() => inspectFolder(current, join(moved, '中')), /今の保存先の中/);
  assert.equal(inspectFolder(current, folder).folder, folder);
  // 保存先を変える前から動いているサーバーは、古い記録を控えない。
  assert.throws(() => backupRegistry(c, folder), /再起動/);
});

test('保存先の中を別の書き方で指定しても、同じ場所と分かって止める', (t) => {
  const { c, folder } = prepare(t);
  const inner = join(c.dir, '中');
  mkdirSync(inner);
  const forms = [inner];
  if (process.platform === 'win32') {
    forms.push('\\\\?\\' + inner);
    const short = execFileSync('cmd', ['/c', 'for %I in ("' + inner + '") do @echo %~sI'], {
      encoding: 'utf8',
      windowsVerbatimArguments: true,
    }).trim();
    if (short !== inner) forms.push(short);
    // 管理用の共有を使えない PC では、この書き方は調べない。
    const share = '\\\\localhost\\' + inner.replace(/^(\w):/, '$1$');
    if (existsSync(share)) forms.push(share);
  }
  for (const path of forms) {
    assert.throws(() => inspectFolder(c, path), /今の保存先の中/, path);
    assert.throws(() => backupRegistry(c, path), /今の保存先の中/, path);
  }
  assert.deepEqual(readdirSync(inner), []);
  assert.equal(inspectFolder(c, folder).folder, folder);
});

test(
  '長すぎる場所は、書く前に長さが理由と示す',
  { skip: process.platform !== 'win32' && 'Windows だけの上限' },
  (t) => {
    const { c, folder } = prepare(t);
    const long = (length) => {
      const path = join(folder, 'x'.repeat(length - folder.length - 1));
      mkdirSync(path);
      return path;
    };
    assert.ok(backupRegistry(c, long(191)).bytes);
    for (const path of [long(192), long(193)]) {
      assert.throws(() => inspectFolder(c, path), /場所の名前が長すぎます/);
      assert.throws(() => backupRegistry(c, path), /場所の名前が長すぎます/);
      assert.deepEqual(readdirSync(path), []);
    }
  },
);

test('記録が使用中・破損・見つからないときは、確認でも作成でも日本語で理由を示す', (t) => {
  const { c, folder } = prepare(t);
  const preview = () => inspectFolder(c, folder);
  const both = (message, runs = [preview, () => backupRegistry(c, folder)]) => {
    for (const run of runs)
      assert.throws(run, (error) => {
        assert.match(error.message, message);
        assert.doesNotMatch(error.message, /is locked|not a database|ENOENT|書き込めません/);
        return true;
      });
    assert.deepEqual(readdirSync(folder), []);
  };
  const writer = new DatabaseSync(c.sqlite);
  try {
    writer.exec('BEGIN EXCLUSIVE');
    // 作成も最初に同じ確認を通る。3秒の待ちを重ねないよう、確認だけを試す。
    both(/別の処理が記録を使用中/, [preview]);
    // 大きな控えの作成中に重なった保存も、同じ理由を示す。
    assert.throws(
      () => updateProjects(c, () => {}),
      (error) => /別の処理が記録を使用中/.test(error.message) && error.errcode === 5,
    );
    writer.exec('ROLLBACK');
  } finally {
    writer.close();
  }
  const kept = c.sqlite + '.safe';
  renameSync(c.sqlite, kept);
  both(/元の記録が見つかりません/);
  writeFileSync(c.sqlite, '壊れた記録'.repeat(200));
  both(/元の記録を正しく読めません/);
});

test('空き不足は書く前に止め、途中で足りなくなっても完成品を残さない', (t) => {
  const { c, folder } = prepare(t);
  assert.throws(() => backupRegistry(c, folder, { space: () => 10 }), /空き容量が足りません/);
  assert.deepEqual(readdirSync(folder), []);
  const full = Object.assign(new Error('database or disk is full'), {
    code: 'ERR_SQLITE_ERROR',
    errcode: 13,
  });
  for (const cause of [full, Object.assign(new Error('x'), { code: 'ENOSPC' })]) {
    assert.throws(
      () =>
        backupRegistry(c, folder, {
          inspect() {
            throw cause;
          },
        }),
      /空き容量が足りません.*控えは作っていません/,
    );
    assert.deepEqual(readdirSync(folder), []);
  }
  // 空きを調べられない場所でも、作成そのものは試す。
  const unknown = () => {
    throw new Error('ENOSYS');
  };
  assert.equal(inspectFolder(c, folder, unknown).free, null);
  assert.ok(backupRegistry(c, folder, { space: unknown }).bytes);
});

test('書き込めないフォルダは理由を示し、何も残さない', (t) => {
  if (process.getuid?.() === 0) return t.skip('管理者は権限の制限を受けない');
  const { c, folder } = prepare(t);
  const windows = process.platform === 'win32';
  const rule = (...args) => execFileSync('icacls', [folder, ...args], { stdio: 'ignore' });
  if (windows) rule('/deny', '*S-1-1-0:(WD,AD)');
  else chmodSync(folder, 0o500);
  try {
    assert.throws(() => backupRegistry(c, folder), /書き込めません.*控えは作っていません/);
  } finally {
    if (windows) rule('/remove:d', '*S-1-1-0');
    else chmodSync(folder, 0o700);
  }
  assert.deepEqual(readdirSync(folder), []);
});

test('できた控えが壊れていれば完成にしない', (t) => {
  const { c, folder } = prepare(t);
  const sql = new DatabaseSync(c.sqlite);
  sql.prepare('UPDATE originals SET data=?').run(Buffer.from('壊れた本文です'));
  sql.close();
  assert.throws(() => backupRegistry(c, folder), /確かめたところ.*控えは作っていません/);
  assert.deepEqual(readdirSync(folder), []);
});

test('途中で強制終了しても未完成と分かる名前だけが残り、次の控えを作れる', (t) => {
  const { c, folder, home } = prepare(t);
  const before = readFileSync(c.sqlite);
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
   import {createBackup} from '${new URL('../../../app/storage/backup.mjs', import.meta.url).href}';
   createBackup(JSON.parse(process.argv[1]),process.argv[2],()=>process.exit(73));
 `,
      JSON.stringify(c),
      folder,
    ],
    { env: { ...process.env, HOME: home, USERPROFILE: home } },
  );
  assert.equal(child.status, 73);
  const [left, ...rest] = readdirSync(folder);
  assert.match(left, /^未完成の控え-/);
  assert.deepEqual(rest, []);
  assert.deepEqual(readFileSync(c.sqlite), before);
  assert.equal(inspectFolder(c, folder).unfinished, 1);
  const result = backupRegistry(c, folder);
  assert.match(basename(result.path), /^案件の控え-\d{8}-\d{6}$/);
  assert.ok(existsSync(join(folder, left)), '他の処理のものかもしれないため自動では消さない');
});

test('案件がない登録簿と、欄が少ない古い記録もそのまま控えて戻せる', (t) => {
  const { repo, aux } = setup(t);
  const home = realpathSync(aux);
  const git = context(repo);
  updateProjects(git, (db) => change(db, { action: 'create', directory: repo, name: '旧形式' }));
  // 世代の欄がない、最初の版の JSON から引き継いだ記録。
  const file = join(git.dir, 'projects.json');
  const { selectionRevision, ...old } = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(Number.isInteger(selectionRevision));
  writeFileSync(file, JSON.stringify(old));
  const folder = join(home, '置き場');
  mkdirSync(folder);
  const empty = openRegistry(null, home);
  assert.equal(backupRegistry(empty, folder, { now: () => at }).projects, 0);
  const c = openRegistry(git, home);
  const result = backupRegistry(c, folder);
  assert.equal(result.projects, 1);
  const other = join(home, '別のホーム');
  mkdirSync(join(other, '.coding-change-review'), { recursive: true });
  copyFileSync(
    join(result.path, 'projects.sqlite'),
    join(other, '.coding-change-review', 'projects.sqlite'),
  );
  // 引継ぎ済みの Git を指定して起動しても、二重に取り込まない。
  assert.deepEqual(readProjects(openRegistry(git, other)), readProjects(c));
});

test('文書の手順どおりに戻すと案件と添付がそろい、戻す前にも戻れる', (t) => {
  const { c, folder, home } = prepare(t);
  // 標準以外へ保存先を変えた後の控えも、標準の場所へ戻せる。
  const moved = join(home, '専用');
  mkdirSync(moved);
  moveRegistry(c, destination(moved));
  const current = openRegistry(null, home);
  const saved = readProjects(current);
  const { path } = backupRegistry(current, folder);
  updateProjects(current, (db) => {
    db.projects[0].name = '控えの後の変更';
  });
  const changed = readProjects(current);

  const data = join(home, '.coding-change-review');
  renameSync(data, data + '-戻す前');
  mkdirSync(data);
  copyFileSync(join(path, 'projects.sqlite'), join(data, 'projects.sqlite'));
  const restored = openRegistry(null, home);
  assert.equal(restored.sqlite, join(data, 'projects.sqlite'));
  assert.deepEqual(readProjects(restored), saved);
  assert.deepEqual(files(restored), ['添付の本文']);
  updateProjects(restored, (db) => {
    db.projects[0].name = '戻した後も保存できる';
  });
  assert.deepEqual(readProjects(openRegistry(null, home)).projects[0].name, '戻した後も保存できる');
  assert.equal(backupRegistry(restored, folder, { now: () => at }).projects, 1);

  // 起動が早すぎた場合と、フォルダごと入れた場合も、手順3からやり直せる。
  const again = (n) => {
    renameSync(data, data + '-失敗' + n);
    mkdirSync(data);
  };
  again(1);
  assert.equal(readProjects(openRegistry(null, home)).projects.length, 0);
  copyFileSync(join(path, 'projects.sqlite'), join(data, 'projects.sqlite'));
  assert.throws(() => openRegistry(null, home), /復旧手順/);
  again(2);
  // Node 22 の cpSync は、文字コードが UTF-8 でない Windows では日本語の名前で異常終了する。
  mkdirSync(join(data, basename(path)));
  for (const name of readdirSync(path))
    copyFileSync(join(path, name), join(data, basename(path), name));
  assert.equal(readProjects(openRegistry(null, home)).projects.length, 0);
  again(3);
  copyFileSync(join(path, 'projects.sqlite'), join(data, 'projects.sqlite'));
  assert.deepEqual(readProjects(openRegistry(null, home)), saved);

  renameSync(data, data + '-やめた');
  renameSync(data + '-戻す前', data);
  const undone = openRegistry(null, home);
  assert.equal(undone.sqlite, current.sqlite);
  assert.deepEqual(readProjects(undone), changed);
});

test('資料の過去の版も控えに入り、戻した後に読め、続きの番号を付けられる', (t) => {
  const { c, folder, home } = prepare(t);
  const edit = (registry, content) =>
    updateProjects(registry, (db) => {
      const [p] = db.projects;
      const doc = { id: 'SPEC-1', type: 'SPEC', title: '受付', specIds: ['SPEC-1'], content };
      p.records = [{ id: 'SPEC-1', title: '受付', specIds: ['SPEC-1'] }];
      p.documents = [doc];
    });
  const bodies = (registry) =>
    transaction(registry, (sql, db) =>
      listVersions(sql, db.projects[0].id, 'SPEC-1').map(
        ({ no }) => readVersion(sql, db.projects[0].id, 'SPEC-1', no).body,
      ),
    );
  edit(c, 'A');
  edit(c, 'B');
  const { path } = backupRegistry(c, folder, { now: () => at });
  edit(c, 'C');
  const other = join(home, '別のホーム');
  mkdirSync(join(other, '.coding-change-review'), { recursive: true });
  copyFileSync(
    join(path, 'projects.sqlite'),
    join(other, '.coding-change-review', 'projects.sqlite'),
  );
  const restored = openRegistry(null, other);
  assert.deepEqual(bodies(restored), ['A', 'B']);
  edit(restored, 'D');
  assert.deepEqual(bodies(restored), ['A', 'B', 'D']);
  assert.deepEqual(bodies(c), ['A', 'B', 'C']);

  // 壊れた版が1つでもあれば完成品にせず、どの資料の第何版かを示す。
  const sql = new DatabaseSync(c.sqlite);
  sql.exec("UPDATE versions SET body='書き換え' WHERE no=2");
  sql.close();
  assert.throws(
    () => backupRegistry(c, folder),
    /「受付」の第2版.*正しく読めません.*控えは作っていません/,
  );
  assert.deepEqual(readdirSync(folder), [name]);
});
