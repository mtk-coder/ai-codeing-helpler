import { files, source, fail } from './files.mjs';

for (const file of source) {
  const test = 'tests/' + file.replace(/\.[cm]?js$/, '.test.mjs');
  if (!files.has(test)) fail(file, '対応するテストがありません ' + test);
}
console.log('実装とテストの対応を確認', source.length);
