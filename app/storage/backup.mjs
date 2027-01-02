import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative } from 'node:path';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { regular } from './attachments.mjs';
import { connect, transaction, verify } from './sqlite.mjs';
import { VersionError, verifyVersions } from './versions.mjs';

const database = 'projects.sqlite';
const unfinished = '未完成の控え-';
const unchanged = '控えは作っていません。元の記録と以前の控えは変えていません。';
const margin = 1024 * 1024;
const freeSpace = (folder) => {
  const { bavail, bsize } = statfsSync(folder);
  return bavail * bsize;
};
const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
function identity(path) {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return ino ? dev + ':' + ino : null;
  } catch {
    return null;
  }
}
// 短い名前、\\?\、共有など、文字が違っても同じ場所になる書き方は、フォルダの識別番号で見分ける。
function inside(parent, path) {
  const way = relative(realpathSync(parent), path);
  if (way === '' || (!isAbsolute(way) && way.split(/[\\/]/)[0] !== '..')) return true;
  const id = identity(parent);
  for (let at = path; id; at = dirname(at)) {
    if (identity(at) === id) return true;
    if (dirname(at) === at) break;
  }
  return false;
}
class BackupError extends Error {}

// 画面に出せる理由だけを返す。原因の例外にはパスなどが含まれるため、本文には写さない。
function reason(cause) {
  if (cause instanceof BackupError) return cause.message;
  const { code, errcode } = cause;
  // SQLite の拡張コードは下位8ビットが種類を示す。
  const kind = errcode & 0xff;
  if (code === 'ENOSPC' || code === 'EDQUOT' || kind === 13)
    return '空き容量が足りません。空きを増やすか、別のフォルダを選んでください。';
  if (['EACCES', 'EPERM', 'EROFS'].includes(code) || [3, 8, 14].includes(kind))
    return 'フォルダに書き込めません。権限を確認するか、別のフォルダを選んでください。';
  if (code === 'ENAMETOOLONG')
    return '場所の名前が長すぎます。もっと短い場所のフォルダを選んでください。';
  if (code === 'ENOENT' || code === 'ENOTDIR')
    return 'フォルダが見つかりません。接続や場所を確認してください。';
  if (code === 'EIO' || kind === 10)
    return '読み書きに失敗しました。控え先の装置の接続を確認するか、別のフォルダを選んでください。';
  if (kind === 11 || kind === 26)
    return '元の記録を正しく読めません。アプリを起動し直し、docs/database/README.md の停止・復旧を確認してください。';
  if (kind === 5) return '別の処理が記録を使用中です。少し待ってからやり直してください。';
  return '控えの作成中に問題が起きました。別のフォルダで試してください。';
}

// 元の記録を読めない理由。控え先の問題と区別する。
function sourceReason(cause) {
  const { code, errcode, message } = cause;
  const kind = errcode & 0xff;
  if (code === 'ENOENT' || code === 'ENOTDIR' || kind === 14)
    return '元の記録が見つかりません。保存先の接続と場所を確認してください。';
  if (code === 'EACCES' || code === 'EPERM' || kind === 3)
    return '元の記録を読めません。保存先の権限を確認してください。';
  // アプリが付けた案内は、そのまま示す。
  if (kind === 5 || (!code && /^保存先/.test(message))) return message;
  return '元の記録を正しく読めません。アプリを起動し直し、docs/database/README.md の停止・復旧を確認してください。';
}
export function readSource(c, fn) {
  try {
    return transaction(c, fn);
  } catch (cause) {
    throw new BackupError(sourceReason(cause), { cause });
  }
}

// SQLite が Windows で開けるパスの上限。
const longest = 251;
// Node 22 の realpathSync は \\?\ で始まる場所を扱えないため、OS の解決に任せる。
function resolved(folder) {
  try {
    return realpathSync(folder);
  } catch {
    return realpathSync.native(folder);
  }
}
// 何も書かずに、控えを置けるフォルダかどうかを調べる。
export function inspectFolder(c, folder, space = freeSpace) {
  if (typeof folder !== 'string' || /[\r\n\0]/.test(folder) || !isAbsolute(folder))
    throw new BackupError('控えを置くフォルダを絶対パスで指定してください。');
  let path;
  try {
    path = resolved(folder);
    if (!statSync(path).isDirectory()) path = undefined;
  } catch {
    /* 下でまとめて案内する */
  }
  if (!path)
    throw new BackupError('フォルダが見つかりません。先にフォルダを作り、場所を確認してください。');
  if ([c.dir, join(c.sqlite, '..')].some((dir) => inside(dir, path)))
    throw new BackupError(
      '今の保存先の中には控えを置けません。一緒に失わないよう、別の場所を選んでください。',
    );
  // 作業中の名前が最も長い。UUID は36文字。
  if (
    process.platform === 'win32' &&
    join(path, unfinished + '0'.repeat(36), database).length > longest
  )
    throw new BackupError('場所の名前が長すぎます。もっと短い場所のフォルダを選んでください。');
  // 保存先を変える前のサーバーが、古い記録を控えないようにする。読めない記録もここで止める。
  const bytes = readSource(c, () => statSync(c.sqlite).size);
  let free = null;
  try {
    free = space(path);
  } catch {
    // 空きを調べられない場所もある。足りなければ書き込みの時点で止まる。
  }
  let names;
  try {
    names = readdirSync(path);
  } catch (cause) {
    throw new BackupError(reason(cause), { cause });
  }
  return {
    folder: path,
    bytes,
    free,
    unfinished: names.filter((name) => name.startsWith(unfinished)).length,
  };
}

function label(date) {
  const two = (n) => String(n).padStart(2, '0');
  return (
    '案件の控え-' +
    [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('') +
    '-' +
    [date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join('')
  );
}
function flush(path) {
  const fd = openSync(path, 'r+');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
// できあがったフォルダの名前を変えて公開する。Windows の rename は同名のファイルを
// 置き換えるため、毎回先に調べる。検査ソフトがファイルを開いている間は少し待つ。
function publish(temp, path) {
  for (let i = 0; ; i++) {
    if (stat(path))
      throw new BackupError('同じ名前の控えまたはファイルがあります。もう一度やり直してください。');
    try {
      return renameSync(temp, path);
    } catch (cause) {
      if (i === 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(cause.code)) throw cause;
      pause(100);
    }
  }
}

// 使用中でも、SQLite の VACUUM INTO で確定済みの1時点を書き出す。共通の書込ロックは取らない。
// 確かめ終わるまでは「未完成」の名前のフォルダで作業し、途中で終了しても完成品に見せない。
export function createBackup(
  c,
  folder,
  validate,
  { inspect, now = () => new Date(), space = freeSpace, guide = '' } = {},
) {
  const target = inspectFolder(c, folder, space);
  const temp = join(target.folder, unfinished + randomUUID());
  let made = false;
  try {
    if (target.free !== null && target.free < target.bytes + margin)
      throw new BackupError(
        '空き容量が足りません。空きを増やすか、別のフォルダを選んでください。',
      );
    const created = now();
    const path = join(target.folder, label(created));
    if (stat(path))
      throw new BackupError('同じ名前の控えまたはファイルがあります。もう一度やり直してください。');
    mkdirSync(temp, { mode: 0o700 });
    made = true;
    const file = join(temp, database);
    const source = connect(c.sqlite);
    try {
      source.prepare('VACUUM INTO ?').run(file);
    } finally {
      source.close();
    }
    // VACUUM INTO はディスクへの書き込みの完了までは待たない。
    flush(file);
    const result = check(c, file, validate, inspect);
    const note = join(temp, '戻し方.txt');
    writeFileSync(note, guide, { flag: 'wx', mode: 0o600, flush: true });
    const { size: bytes } = regular(file, Infinity);
    publish(temp, path);
    return { path, createdAt: created.toISOString(), bytes, ...result };
  } catch (cause) {
    let left = '';
    if (made)
      try {
        rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        left = '「' + unfinished + '」で始まる途中のフォルダが残りました。使わずに消してください。';
      }
    throw new Error(reason(cause) + unchanged + left, { cause });
  }
}
function check(c, file, validate, inspect) {
  let sql;
  try {
    sql = connect(file);
    const db = verify(sql, c.storeId, validate);
    verifyVersions(sql);
    const attachments = sql.prepare('SELECT COUNT(*) AS n FROM originals').get().n;
    const result = { projects: db.projects.length, attachments };
    return inspect ? { ...result, inspected: inspect(db, sql) } : result;
  } catch (cause) {
    // 容量不足や装置の取り外しは、壊れているとは言わず、その理由を示す。
    if (cause instanceof VersionError)
      throw new BackupError(
        cause.message +
          '今の資料には影響しません。docs/database/README.md の停止・復旧を確認してください。',
        { cause },
      );
    if (cause.code && ![11, 26].includes(cause.errcode & 0xff)) throw cause;
    throw new BackupError(
      '作った控えを開いて確かめたところ、正しく読めませんでした。元の記録も壊れていないか、アプリを起動し直して確かめてください。',
      { cause },
    );
  } finally {
    sql?.close();
  }
}
