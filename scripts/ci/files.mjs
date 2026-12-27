import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';

// コミット前のファイルも含める。個人用サンプルなど Git の除外設定を尊重する。
export const files = new Set(
  execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
    .split('\0')
    .filter((p) => p && existsSync(p)),
);
export const source = [...files].filter((p) => /^(app|front)\/.*\.[cm]?js$/.test(p));
export const read = (path) => readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
export function fail(file, message) {
  console.error(file + ' — ' + message);
  process.exitCode = 1;
}
export function isKnown(path) {
  return files.has(path) || [...files].some((p) => p.startsWith(posix.join(path, '/')));
}
