import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, git } from '../../helpers/review.mjs';
import { context } from '../../../app/integrations/git.mjs';
import { assertCreatable, isNewPath, requireScope } from '../../../app/core/new-file.mjs';

test('新規パスは既存との重複、機密名、隠しパス、範囲外を名前だけで拒否する', () => {
  assert.ok(isNewPath('src/new.js', ['note.txt']));
  for (const path of [
    'note.txt',
    'NOTE.txt',
    '../a.txt',
    '/a.txt',
    'a\\b.txt',
    '.env',
    'src/.hidden/a.js',
    'key.pem',
    'src/token.js',
    'data.sqlite',
    'a'.repeat(47) + '/' + 'b.'.repeat(120) + 'js',
  ])
    assert.equal(isNewPath(path, ['note.txt']), false, path);
  assert.throws(
    () => requireScope(false),
    (error) => error.failure === 'scope',
  );
});

test('作成先に未追跡・除外対象・リンク・ファイルの親があれば停止する', (t) => {
  const { repo, aux } = setup(t);
  const { root } = context(repo);
  writeFileSync(join(root, '.gitignore'), 'build/\n');
  writeFileSync(join(root, 'local.txt'), '未追跡');
  mkdirSync(join(root, 'src'));
  git(root, 'add', '.gitignore');
  symlinkSync(aux, join(root, 'linked'), 'junction');
  assert.doesNotThrow(() => assertCreatable(root, []));
  assert.doesNotThrow(() => assertCreatable(root, ['src/a.js', 'deep/er/b.js']));
  for (const paths of [
    ['note.txt'],
    ['note.txt/a.js'],
    ['local.txt'],
    ['build/a.js'],
    ['linked/a.js'],
    ['src/a.js', 'src/A.js'],
    ['src'],
  ])
    assert.throws(
      () => assertCreatable(root, paths),
      (error) => error.failure === 'scope',
      paths.join(),
    );
});
