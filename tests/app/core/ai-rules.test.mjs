import test from 'node:test';
import assert from 'node:assert/strict';
import { checkChanges } from '../../../app/core/ai-rules.mjs';

const policy = {
  allowedPaths: ['src/', 'README.md'],
  deniedPaths: ['src/private/', 'src/key'],
  maxFiles: 2,
  maxLines: 3,
};
const change = (path, added = 1, removed = 0) => ({ path, added, removed });

test('同一ファイルの複数ブロック、追加と削除の合算、上限一致と超過', () => {
  const changes = [change('src/a'), change('src/a', 0, 1), change('README.md')];
  assert.deepEqual(checkChanges(policy, changes), { files: 2, lines: 3 });
  assert.throws(() => checkChanges(policy, [...changes, change('src/b', 0)]), /上限/);
  assert.throws(() => checkChanges(policy, [...changes, change('src/a', 0, 1)]), /上限/);
  assert.deepEqual(
    checkChanges({ ...policy, maxLines: 1, maxFiles: 1 }, [change('src/private2/a')]),
    { files: 1, lines: 1 },
  );
});

test('禁止優先、セグメント境界、絶対パス、別名と相対移動を拒否', () => {
  for (const path of [
    'README.md/a',
    'src2/a',
    'src/key',
    'src/PRIVATE/a',
    'src/private/x',
    '/src/a',
    'C:/src/a',
    'src/a:b',
    'src/../a',
    'src/.',
    'src//a',
    'src/a/',
    'src/..\\x',
    'src/.Git/config',
    'src/a.',
    'src/a\0',
    'src/NUL.txt',
    'src/FILE~1/a',
    null,
  ])
    assert.throws(() => checkChanges(policy, [change(path)]), /パス|許可/);
});

test('未指定や不正な規模を許可しない', () => {
  for (const n of [0, -1, 1.1, '1', null, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    for (const key of ['maxFiles', 'maxLines'])
      assert.throws(() => checkChanges({ ...policy, [key]: n }, [change('src/a')]), /上限/);
    if (n !== 0) assert.throws(() => checkChanges(policy, [change('src/a', 0, n)]), /行数/);
  }
  for (const invalid of [
    { allowedPaths: [] },
    { allowedPaths: ['src/*'] },
    { deniedPaths: null },
    { deniedPaths: ['../'] },
  ])
    assert.throws(() => checkChanges({ ...policy, ...invalid }, [change('src/a')]));
  for (const invalid of [[], null, [{}], [null]])
    assert.throws(() => checkChanges(policy, invalid));
});
