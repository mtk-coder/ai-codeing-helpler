import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setup } from '../../../helpers/review.mjs';
import { detect, executionDefinition } from '../../../../app/services/testing/detect.mjs';
import { settings } from '../../../../app/services/review/tools.mjs';
import { runChecks } from '../../../../app/services/testing/runner.mjs';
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

test('pnpm workspace の所属先から版と管理方式だけを継承し、所属変更で実行許可を失効', (t) => {
  const { repo } = setup(t);
  const write = (file, text) => writeFileSync(join(repo, file), text);
  write(
    'package.json',
    JSON.stringify({
      packageManager: 'pnpm@9',
      engines: { node: '>=22' },
      scripts: { 'test:root': 'root' },
    }),
  );
  write('pnpm-workspace.yaml', 'packages:\n - packages/*\n');
  write('pnpm-lock.yaml', 'lockfileVersion: 9.0');
  mkdirSync(join(repo, 'packages/ui/src'), { recursive: true });
  write(
    'packages/ui/package.json',
    JSON.stringify({ scripts: { test: 'vitest', build: 'tsc', lint: 'eslint .' } }),
  );
  write('packages/ui/src/index.ts', 'export class Foo {}');
  const project = { id: 'p', directory: repo };
  const db = { projects: [project], activeProjectId: 'p', selectionRevision: 0 };
  const initial = settings(db);
  const children = initial.detection.options.filter((r) => r.cwd === 'packages/ui');
  assert.equal(children.length, 2);
  for (const r of children) {
    assert.equal(r.version, '>=22');
    assert.equal(r.manager, 'pnpm');
    assert.equal(r.conflict, false);
    assert.deepEqual(
      [r.test, r.build, r.analysis],
      ['pnpm run test', 'pnpm run build', 'pnpm run lint'],
    );
    assert.match(r.origin, /packages\/ui\/package.json scripts.test.*所属先指定.*pnpm@9/);
    assert.match(r.evidence.join(' '), /pnpm-workspace.yaml.*engines.node.*pnpm-lock.yaml/);
  }
  const runner = {
    runtime: 'docker',
    language: 'TypeScript',
    version: '>=22',
    manager: 'pnpm',
    cwd: 'packages/ui',
    image: 'sha256:' + '1'.repeat(64),
    files: [],
    build: [],
    analysis: [],
    test: ['pnpm', 'run', 'test'],
    timeout: 10,
    approved: true,
    detection: initial.detection.revision,
  };
  settings(db, { ...initial, runner, confirmRunner: true });
  assert.ok(executionDefinition('pnpm-workspace.yaml'));
  write('pnpm-workspace.yaml', "packages: ['packages/*', '!packages/ui']");
  const changed = detect(repo);
  assert.notEqual(changed.revision, initial.detection.revision);
  const excluded = changed.options.find((r) => r.cwd === 'packages/ui');
  assert.equal(excluded.version, '');
  assert.equal(excluded.manager, 'npm');
  assert.match(excluded.origin, /管理方式.*推定/);
  assert.match(excluded.evidence.join(' '), /対象外/);
  let invoked = false;
  const { result } = runChecks(
    project,
    [],
    new Map([['packages/ui/src/index.ts', 'class Foo {}']]),
    {
      inspect() {
        invoked = true;
      },
    },
  );
  assert.equal(result.status, 'skipped');
  assert.equal(invoked, false);
});

test('子指定、所属先指定、ロック、推定を区別し、所属不明や競合を表示する', (t) => {
  const { repo } = setup(t);
  mkdirSync(join(repo, 'ui'));
  const write = (file, pkg) => writeFileSync(join(repo, file), JSON.stringify(pkg));
  const child = () => detect(repo).options.find((r) => r.cwd === 'ui');
  write('package.json', {
    workspaces: { packages: ['ui'] },
    packageManager: 'pnpm@9',
    engines: { node: '22' },
  });
  write('ui/package.json', {
    packageManager: 'yarn@4',
    engines: { node: '24' },
    scripts: { test: 'jest' },
  });
  assert.equal(child().test, 'yarn run test');
  assert.equal(child().version, '24');
  assert.match(child().origin, /直接指定.*yarn@4/);
  assert.equal(child().conflict, true);
  write('ui/package.json', { packageManager: 'pnpm@8' });
  assert.equal(child().conflict, true);
  assert.match(child().origin, /直接指定.*pnpm@8/);
  write('ui/package.json', { scripts: { test: 'jest' } });
  write('ui/package-lock.json', {});
  assert.equal(child().manager, 'pnpm');
  assert.equal(child().conflict, true);
  write('package.json', { workspaces: ['ui'] });
  assert.match(child().origin, /直接ロック ui\/package-lock.json/);
  write('pnpm-workspace.yaml', { packages: ['other/*'] });
  assert.equal(child().conflict, true);
  assert.match(child().evidence.join(' '), /所属不明/);
  writeFileSync(join(repo, 'pnpm-workspace.yaml'), 'packages: [');
  assert.equal(child().conflict, true);
  write('package.json', { packageManager: 'pnpm@9', engines: { node: '22' } });
  assert.equal(child().version, '');
  assert.equal(child().manager, 'npm');
});
