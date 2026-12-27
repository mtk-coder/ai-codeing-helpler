import { files, fail, read } from './files.mjs';
import { parse } from 'yaml';

const dirs = new Set();
for (const file of files) {
  if (/^\.github\/workflows\/.*\.ya?ml$/.test(file)) {
    const workflow = parse(read(file));
    if (!workflow?.on || !Object.keys(workflow.jobs ?? {}).length)
      fail(file, 'on または jobs がありません');
  }
  if (!/^(app|front|tests|scripts|docs)\//.test(file)) continue;
  const parts = file.split('/');
  parts.pop();
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i + 1).join('/');
    if (dirs.has(dir)) continue;
    dirs.add(dir);
    if (!/^[a-z][a-z0-9]*([-_][a-z0-9]+)*$/.test(parts[i]))
      fail(dir, 'ディレクトリ名には英小文字で始まる英数字と - または _ を使用してください');
  }
  if (/^(app|front)\/.*\.(test|spec|e2e)\.[cm]?js$/.test(file))
    fail(file, 'テストは tests/ に置いてください');
}
console.log('ディレクトリを確認', dirs.size);
