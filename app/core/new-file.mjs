import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { checkChanges } from './ai-rules.mjs';
import { git } from '../integrations/git.mjs';
import { checkPublic } from '../integrations/claude.mjs';

// 未作成のファイルは内容のハッシュを持たない。適用済みの版と混同しない値で記録する。
export const absent = 'absent';
export const maxTargets = 25;

export function requireScope(ok) {
  if (ok) return;
  const error = new Error(
    '許可していない新規ファイル、または対象外のファイルを含むため変更案を拒否しました。',
  );
  error.failure = 'scope';
  throw error;
}

// 既存・新規のどちらにも同じ保護を適用する。隠しパスと鍵・DB の名前は扱わない。
export function checkPathName(path) {
  checkChanges({ allowedPaths: [path], deniedPaths: [], maxFiles: 1, maxLines: 1 }, [
    { path, added: 0, removed: 0 },
  ]);
  if (
    /(^|\/)(?:\.|id_(?:rsa|ed25519|ecdsa|dsa)|.*(?:vault|keyring|keystore))|\.(?:pem|key|crt|p12|pfx|jks|env|kdbx|der|p8|db|sqlite)$/i.test(
      path,
    )
  )
    throw new Error('対象外のパスです。');
  checkPublic(path);
}

const fold = (path) => path.normalize('NFC').toLowerCase();

// 保存済みの案の再検証にも使うため、ディスクを読まずに名前だけで判定する。
export function isNewPath(path, existing) {
  try {
    checkPathName(path);
    return path.length <= 256 && !existing.some((p) => fold(p) === fold(path));
  } catch {
    return false;
  }
}

function missing(path) {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
}

function ignored(root, paths) {
  try {
    return git(root, ['check-ignore', '--no-index', '-z', '--stdin'], paths.join('\0') + '\0');
  } catch (error) {
    // Git は該当なしを終了コード 1 で返す。それ以外の失敗は許可とみなさない。
    if (error.cause?.status === 1) return '';
    throw error;
  }
}

// 除外した機密ファイルや未追跡ファイルの上書き、リンク経由の書込みを防ぐ。
export function assertCreatable(root, paths) {
  if (!paths.length) return;
  try {
    const tracked = git(root, ['ls-files', '-z']).split('\0').filter(Boolean);
    const names = new Set(tracked.map(fold));
    requireScope(new Set(paths.map(fold)).size === paths.length);
    for (const path of paths) {
      checkPathName(path);
      requireScope(!names.has(fold(path)));
      const parts = path.split('/');
      let full = root;
      let parent = '';
      for (const name of parts.slice(0, -1)) {
        parent += (parent && '/') + name;
        requireScope(!names.has(fold(parent)));
        full = join(full, name);
        if (missing(full)) break;
        requireScope(
          lstatSync(full).isDirectory() && realpathSync.native(full) === full,
        );
      }
      requireScope(missing(join(root, path)));
    }
    requireScope(!ignored(root, paths));
  } catch {
    requireScope(false);
  }
}
