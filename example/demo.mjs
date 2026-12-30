import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// 名前だけなら example/<名前>/<名前>.json を開く。フォルダや JSON の直接指定も可能。
const examples = dirname(fileURLToPath(import.meta.url));
const input = process.argv[2] || 'demo';
const target = /^[\w-]+$/.test(input) ? join(examples,input) : resolve(input);
const plan = statSync(target,{throwIfNoEntry:false})?.isDirectory() ? join(target,basename(target)+'.json') : target;
if (!statSync(plan,{throwIfNoEntry:false})?.isFile()) {
  console.error('サンプルの計画が見つかりません。指定した名前またはパスを確認してください。',input);
  process.exit(1);
}
const folder = mkdtempSync(join(tmpdir(), 'review-demo-'));
process.env.HOME=process.env.USERPROFILE=folder;
const repo = join(folder, 'sample');
const script = fileURLToPath(new URL('../app/review.mjs', import.meta.url));
const git = (...args) => execFileSync('git', ['-C', repo, ...args]);
process.on('exit', () => rmSync(folder, {recursive:true, force:true, maxRetries:3}));
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

execFileSync('git', ['init', '-q', repo]);
git('config', 'core.autocrlf', 'false');
const file = join(repo, 'index.html');
const original = '<button>OK</button>\n';
writeFileSync(file, original);
git('add', 'index.html');
git('-c', 'user.name=Demo', '-c', 'user.email=demo@example.test', 'commit', '-qm', 'Initial');
execFileSync(process.execPath, [script, 'start', repo, plan]);
// 保存ボタンの差分は demo 専用。他のサンプルは計画と説明だけを表示する。
if (plan === join(examples,'demo','demo.json')) {
  writeFileSync(file, '<button>設定を保存</button>\n');
  const patch = join(folder, 'button.diff');
  writeFileSync(patch, git('diff'));
  writeFileSync(file, original);
  execFileSync(process.execPath, [script, 'propose', repo, 'button', patch]);
}
process.argv = [process.execPath, script, 'serve', repo];
await import('../app/review.mjs');
