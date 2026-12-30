import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setup } from '../../../helpers/review.mjs';
import { detect } from '../../../../app/services/testing/detect.mjs';
test('混在案件の検出は静的で案件外・依存物を除外し競合と定義を区別', (t) => {
  const { repo, aux } = setup(t);
  assert.deepEqual(detect(repo).options, []);
  for (const dir of ['web', 'python', 'node_modules', 'dist', 'vendor']) mkdirSync(join(repo, dir));
  symlinkSync(aux, join(repo, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const dir of ['external', 'node_modules', 'dist', 'vendor'])
    writeFileSync(join(repo, dir, 'bad.cs'), '');
  writeFileSync(
    join(repo, 'web/package.json'),
    JSON.stringify({ scripts: { test: 'touch marker', build: 'tsc' }, engines: { node: '22' } }),
  );
  for (const name of ['pnpm-lock.yaml', 'yarn.lock', 'src.ts'])
    writeFileSync(join(repo, 'web', name), '');
  writeFileSync(
    join(repo, 'python/pyproject.toml'),
    'requires-python = ">=3.11"\n[tool.pytest.ini_options]',
  );
  const { options, revision } = detect(repo);
  assert.equal(options.length, 5);
  assert.ok(
    options.some(
      (r) =>
        r.language === 'Python' &&
        r.version === '>=3.11' &&
        r.test === 'python -m pytest' &&
        r.origin.includes('推定'),
    ),
  );
  assert.ok(
    options.some(
      (r) =>
        r.language === 'TypeScript' &&
        r.cwd === 'web' &&
        r.version === '22' &&
        r.test === 'pnpm run test' &&
        r.conflict &&
        r.origin.includes('定義'),
    ),
  );
  assert.ok(!existsSync(join(repo, 'web/marker')));
  writeFileSync(join(repo, 'web/package.json'), '{}');
  assert.notEqual(detect(repo).revision, revision);
  for (const file of ['main.go', 'app.csproj', 'Main.java', 'composer.json', 'Cargo.toml'])
    writeFileSync(join(repo, file), '');
  assert.deepEqual(
    new Set(
      detect(repo)
        .options.filter((r) => r.cwd === '.')
        .map((r) => r.language),
    ),
    new Set(['Go', 'C#', 'Java', 'PHP', 'Rust']),
  );
});
