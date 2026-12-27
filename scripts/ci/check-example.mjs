import { files, read, fail } from './files.mjs';
import { plan } from '../../app/services/review/start.mjs';
const names = new Set(['demo', 'plan', 'test']);
for (const file of files) {
  const match = file.match(/^example\/([^/]+)\/(.*\.(?:json|md))$/);
  if (!match) continue;
  const [, name, filename] = match;
  names.add(name);
  if (![name + '.json', name + '.md'].includes(filename))
    fail(file, 'ディレクトリと同名の JSON / Markdown にしてください');
}
for (const name of names) {
  const base = 'example/' + name + '/' + name;
  if (!files.has(base + '.md') || !read(base + '.md').trim())
    fail(base + '.md', '説明がありません');
  if (!files.has(base + '.json')) {
    fail(base + '.json', '計画がありません');
    continue;
  }
  try {
    plan(JSON.parse(read(base + '.json')));
  } catch (error) {
    fail(base + '.json', error.message);
  }
}
console.log('サンプルを確認', names.size);
