import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import {
  openSync,
  closeSync,
  readSync,
  lstatSync,
  readFileSync,
  realpathSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
  linkSync,
  unlinkSync,
  copyFileSync,
  constants,
} from 'node:fs';
import { locked, save } from './state.mjs';
import { regular, validName, max, ownerKeys } from './attachments.mjs';
import { parseJSON } from '../core/json.mjs';
import { catchUp } from './versions.mjs';

const requireNode = createRequire(import.meta.url);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
const filename = 'projects.sqlite';
// 添付を含むデータベース全体をメモリに展開しない。
function checksum(path) {
  const fd = openSync(path, 'r');
  try {
    const h = createHash('sha256'),
      block = Buffer.alloc(1024 * 1024);
    for (let size; (size = readSync(fd, block)) > 0;) h.update(block.subarray(0, size));
    return h.digest('hex');
  } finally {
    closeSync(fd);
  }
}
const recovery =
  '保存先・登録簿・添付または参照を確認できません。上書きせず停止しました。docs/database/README.md の復旧手順を確認してください。';
function check(ok) {
  if (!ok) throw new Error(recovery);
}
function setting(dir) {
  const file = join(dir, 'storage.json');
  if (!stat(file)) {
    check(!stat(join(dir, 'storage-initialized')));
    return null;
  }
  regular(file, 65536);
  const config = parseJSON(readFileSync(file, 'utf8'));
  check(
    config.version === 1 &&
      isAbsolute(config.path) &&
      basename(config.path) === filename &&
      typeof config.id === 'string',
  );
  return config;
}
function publish(c) {
  save({ ...c, file: join(c.dir, 'storage.json') }, { version: 1, path: c.sqlite, id: c.storeId });
}
export function connect(path, create = false) {
  if (!create) {
    check(regular(path, Infinity).size > 0);
    check(realpathSync(dirname(path)) === dirname(path));
  }
  const { DatabaseSync } = requireNode('node:sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL');
    check(db.prepare('PRAGMA journal_mode').get().journal_mode === 'delete');
    return db;
  } catch (cause) {
    db.close();
    throw cause;
  }
}
function audit(sql, id) {
  check(sql.prepare('PRAGMA integrity_check').get().integrity_check === 'ok');
  check(sql.prepare('PRAGMA user_version').get().user_version === 1);
  const rows = sql.prepare('SELECT * FROM registry').all();
  check(rows.length === 1 && rows[0].id === id && rows[0].digest === hash(rows[0].body));
  return parseJSON(rows[0].body);
}
function secret(key, value) {
  if (
    /^(?:authorization|password|secret|token|accessToken|refreshToken|apiKey|session|sessionId|bearer|cookie|clientSecret|githubToken|anthropicApiKey|openaiApiKey)$/i.test(
      key.replace(/[-_]/g, ''),
    )
  )
    throw new Error('認証情報やセッションは保存できません。');
  return value;
}
export function put(sql, id, db) {
  const body = JSON.stringify(db, secret);
  sql.prepare('INSERT OR REPLACE INTO registry VALUES (?,?,?)').run(id, body, hash(body));
}
// MCP は既存の登録簿だけを参照し、初期化・旧データ移行を行わない。
export function existingRegistry(home = homedir()) {
  const dir = join(realpathSync(home), '.coding-change-review');
  const { path: sqlite, id: storeId } = setting(dir);
  return { dir, sqlite, storeId, root: null };
}
export function transaction(c, fn, write = false) {
  try {
    return transact(c, fn, write);
  } catch (cause) {
    if ((cause.errcode & 0xff) !== 5) throw cause;
    // 大きな控えの作成中などに、別の処理が記録を使っている場合。
    throw Object.assign(
      new Error('別の処理が記録を使用中です。少し待ってからやり直してください。', { cause }),
      { code: cause.code, errcode: 5 },
    );
  }
}
function transact(c, fn, write) {
  const current = setting(c.dir);
  if (current?.path !== c.sqlite || current.id !== c.storeId)
    throw new Error('保存先が変わりました。再起動してください。');
  const sql = connect(c.sqlite);
  try {
    sql.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    check(sql.prepare('PRAGMA user_version').get().user_version === 1);
    const row = sql.prepare('SELECT body,digest FROM registry WHERE id=?').get(c.storeId);
    check(row && hash(row.body) === row.digest);
    const result = fn(sql, parseJSON(row.body));
    sql.exec('COMMIT');
    return result;
  } finally {
    sql.close();
  }
}

export function originals(sql, projectId) {
  return sql
    .prepare('SELECT id,meta FROM originals WHERE project=?')
    .all(projectId)
    .map((row) => {
      const item = parseJSON(row.meta);
      check(item.id === row.id && item.projectId === projectId);
      return item;
    });
}
export function storeOriginal(sql, item, bytes) {
  sql
    .prepare('INSERT INTO originals VALUES (?,?,?,?,?)')
    .run(item.projectId, item.id, JSON.stringify(item, secret), bytes, hash(bytes));
}
export function original(sql, item) {
  const row = sql
    .prepare('SELECT data,digest FROM originals WHERE project=? AND id=?')
    .get(item.projectId, item.id);
  check(row && row.data.length === item.size && hash(row.data) === row.digest);
  return Buffer.from(row.data);
}
function validateItem(p, item) {
  check(
    item.projectId === p.id &&
      /^[0-9a-f-]{36}$/.test(item.id) &&
      validName(item.name) &&
      ['inspection', 'spec', 'rule'].includes(item.kind) &&
      (item.ownerId === null || ownerKeys(p).has(item.kind + ':' + item.ownerId)) &&
      Number.isInteger(item.size) &&
      item.size > 0 &&
      item.size <= max,
  );
}
export function verify(sql, id, validate) {
  const db = audit(sql, id);
  JSON.stringify(db, secret);
  sql.prepare('SELECT source,digest,projects,attachments FROM imports').all();
  validate(db);
  let count = 0;
  for (const p of db.projects)
    for (const item of originals(sql, p.id)) {
      validateItem(p, item);
      original(sql, item);
      count++;
    }
  check(sql.prepare('SELECT COUNT(*) AS n FROM originals').get().n === count);
  return db;
}
function entries(dir) {
  if (!stat(dir)) return [];
  check(stat(dir).isDirectory());
  return readdirSync(dir).sort();
}
function legacy(source) {
  if (stat(source.dir)) check(stat(source.dir).isDirectory());
  const file = join(source.dir, 'projects.json');
  const root = join(source.dir, 'attachments');
  const folders = entries(root).filter((name) => entries(join(root, name)).length);
  if (!stat(file)) {
    check(!folders.length);
    return null;
  }
  regular(file, Infinity);
  const raw = readFileSync(file);
  const db = parseJSON(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  check(db.root === source.root && Array.isArray(db.projects));
  if (db.selectionRevision === undefined) db.selectionRevision = 0;
  JSON.stringify(db, secret);
  const files = new Map([['projects.json', hash(raw)]]);
  const items = [];
  for (const folder of folders) {
    const p = db.projects.find((p) => hash(JSON.stringify(p.id)) === folder);
    check(p);
    const names = entries(join(root, folder));
    const metas = names.filter((n) => /^[0-9a-f-]{36}\.json$/.test(n));
    check(names.length === 2 * metas.length);
    for (const name of metas) {
      const path = join('attachments', folder, name);
      regular(join(source.dir, path), 8192);
      const meta = readFileSync(join(source.dir, path));
      const item = parseJSON(new TextDecoder('utf-8', { fatal: true }).decode(meta));
      validateItem(p, item);
      JSON.stringify(item, secret);
      check(item.id + '.json' === name);
      const data = path.slice(0, -5);
      check(regular(join(source.dir, data), max).size === item.size);
      files.set(path, hash(meta));
      files.set(data, hash(readFileSync(join(source.dir, data))));
      items.push({ item, data });
    }
  }
  return { db, files, items, digest: hash(JSON.stringify([...files])) };
}
function migrate(c, sql, source, db, validate) {
  const old = legacy(source);
  const key = hash(source.dir);
  const previous = sql.prepare('SELECT digest FROM imports WHERE source=?').get(key);
  if (!old) return;
  if (previous) {
    if (previous.digest !== old.digest)
      throw new Error('移行済みの旧登録簿または添付が変更されました。復旧手順を確認してください。');
    return;
  }
  const before = db.projects.length;
  for (const p of old.db.projects) {
    if (db.projects.some((x) => x.id === p.id || !relative(x.directory, p.directory)))
      throw new Error('案件IDまたはフォルダが重複しています。復旧手順を確認してください。');
    db.projects.push(p);
  }
  if (!before && !db.selectionRevision && !db.activeProjectId) {
    db.activeProjectId = old.db.activeProjectId;
    db.selectionRevision = old.db.selectionRevision;
  }
  validate({ ...old.db, root: null });
  validate(db);
  const backup = join(c.dir, 'backup-' + randomUUID());
  mkdirSync(backup, { mode: 0o700 });
  for (const [name, digest] of old.files) {
    const path = join(backup, name);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const bytes = readFileSync(join(source.dir, name));
    check(hash(bytes) === digest);
    writeFileSync(path, bytes, { flag: 'wx', mode: 0o600, flush: true });
    check(hash(readFileSync(path)) === digest);
  }
  for (const { item, data } of old.items)
    storeOriginal(sql, item, readFileSync(join(backup, data)));
  sql
    .prepare('INSERT INTO imports VALUES (?,?,?,?)')
    .run(key, old.digest, old.db.projects.length, old.items.length);
  put(sql, c.storeId, db);
  const after = verify(sql, c.storeId, validate);
  check(
    after.projects.length === before + old.db.projects.length &&
      JSON.stringify(after) === JSON.stringify(db),
  );
  check(legacy(source)?.digest === old.digest);
}

// 過去の版を足せなくても、今の記録は使える。起動を続け、次の起動か保存で追いつく。
function addVersions(sql, db) {
  try {
    sql.exec('BEGIN IMMEDIATE');
    catchUp(sql, db);
    sql.exec('COMMIT');
  } catch (cause) {
    console.error(
      (cause.errcode & 0xff) === 13
        ? '空き容量が足りないため、資料の過去の版を追加できませんでした。今の記録は使えます。空きを増やして起動し直してください。'
        : '資料の過去の版を追加できませんでした。今の記録は使えます。次の起動でやり直します。',
    );
  }
}

export function registry(repo, validate, home = homedir()) {
  const dir = join(realpathSync(home), '.coding-change-review');
  if (stat(dir)) check(stat(dir).isDirectory());
  return locked({ dir }, () => {
    try {
      const config = setting(dir);
      const path = config?.path ?? join(dir, filename);
      const fresh = !config && !stat(path);
      const c = {
        dir,
        root: repo?.root ?? null,
        sqlite: path,
        storeId: config?.id ?? randomUUID(),
      };
      const temp = join(dir, '.init-' + randomUUID());
      if (fresh) writeFileSync(temp, '', { flag: 'wx', mode: 0o600 });
      const sql = connect(fresh ? temp : path, fresh);
      try {
        sql.exec('BEGIN IMMEDIATE');
        if (fresh) {
          sql.exec(`PRAGMA user_version=1;
            CREATE TABLE registry(id TEXT PRIMARY KEY,body TEXT NOT NULL,digest TEXT NOT NULL) STRICT;
            CREATE TABLE imports(source TEXT PRIMARY KEY,digest TEXT NOT NULL,projects INTEGER,attachments INTEGER) STRICT;
            CREATE TABLE originals(project TEXT,id TEXT,meta TEXT NOT NULL,data BLOB NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(project,id)) STRICT;`);
          put(sql, c.storeId, {
            version: 1,
            root: null,
            activeProjectId: null,
            selectionRevision: 0,
            projects: [],
          });
        } else if (!config) c.storeId = sql.prepare('SELECT id FROM registry').get().id;
        const db = verify(sql, c.storeId, validate);
        migrate(c, sql, { dir, root: null }, db, validate);
        if (repo) migrate(c, sql, repo, db, validate);
        sql.exec('COMMIT');
        addVersions(sql, db);
      } finally {
        sql.close();
      }
      if (fresh) {
        linkSync(temp, path);
        unlinkSync(temp);
      }
      if (!config) publish(c);
      const marker = join(dir, 'storage-initialized');
      if (!stat(marker)) writeFileSync(marker, '1', { flag: 'wx', mode: 0o600 });
      return c;
    } catch (cause) {
      if (cause.code === 'ERR_UNKNOWN_BUILTIN_MODULE')
        throw new Error('Node.js 22.13 以上の22系または24系を使用してください。', { cause });
      throw new Error(
        (/^(案件ID|移行済み|認証情報)/.test(cause.message)
          ? cause.message
          : (cause.errcode & 0xff) === 13
            ? '空き容量が足りません。空きを増やしてからやり直してください。'
            : '') + recovery,
        { cause },
      );
    }
  });
}

export function destination(folder) {
  check(isAbsolute(folder));
  const dir = realpathSync(folder);
  check(stat(dir).isDirectory());
  if (entries(dir).length) throw new Error('上書き防止のため空の専用フォルダを選んでください。');
  return join(dir, filename);
}
export function relocate(c, path, validate) {
  return locked(c, () => {
    check(destination(dirname(path)) === path);
    transaction(c, () => {});
    const temp = join(dirname(path), '.copy-' + randomUUID());
    try {
      copyFileSync(c.sqlite, temp, constants.COPYFILE_EXCL);
      const sql = connect(temp);
      try {
        verify(sql, c.storeId, validate);
      } finally {
        sql.close();
      }
      check(checksum(c.sqlite) === checksum(temp));
      check(entries(dirname(path)).length === 1);
      linkSync(temp, path);
      unlinkSync(temp);
      publish({ ...c, sqlite: path });
      return { path, restart: true };
    } catch (cause) {
      throw new Error(
        '保存先変更に失敗しました。元の保存先を維持します。権限と空き容量を確認してください。',
        { cause },
      );
    }
  });
}
