import test from 'node:test';
import assert from 'node:assert/strict';
import { settings } from '../../../../app/services/review/tools.mjs';
import { runChecks, runnerCurrent } from '../../../../app/services/testing/runner.mjs';
import { setup } from '../../../helpers/review.mjs';
import { writeFileSync } from 'node:fs';

test('模擬ランナーは案件の明示許可・入力・環境を照合し旧許可を転用しない', (t) => {
  const { repo, file } = setup(t, 'tests.js', 'console.log("test")');
  const project = { id: 'p', directory: repo };
  const db = { projects: [project], activeProjectId: 'p', selectionRevision: 0 };
  const initial = settings(db);
  const runner = {
    approved: true,
    detection: initial.detection.revision,
    language: 'TypeScript',
    version: '22',
    manager: 'npm',
    runtime: 'docker',
    cwd: '.',
    image: 'sha256:' + '1'.repeat(64),
    files: ['tests.js'],
    build: ['tsc'],
    analysis: [],
    test: ['node', '--test'],
    timeout: 10,
  };
  assert.throws(() => settings(db, { ...initial, runner }));
  for (const bad of [
    { runtime: 'host' },
    { image: 'latest' },
    { timeout: 0 },
    { files: ['../x'] },
    { test: [] },
    { test: ['node', 'secret=x'] },
    { mount: '/' },
    { detection: '0'.repeat(64) },
  ])
    assert.throws(() =>
      settings(db, { ...initial, runner: { ...runner, ...bad }, confirmRunner: true }),
    );
  const draft = settings(db, { ...initial, runner: { ...runner, approved: false } });
  const files = new Map([['lib.ts', 'export class Sum { values = [1, 2]; }']]);
  let calls = 0;
  const adapter = {
    inspect: () => ({ environment: 'v1' }),
    execute: (r, f) => {
      calls++;
      assert.equal(f.size, 2);
      assert.deepEqual(r, runner);
      return { status: 'passed', details: ['test 合格'] };
    },
  };
  assert.equal(runChecks(project, [], files, adapter).result.status, 'skipped');
  assert.equal(calls, 0);
  const saved = settings(db, { ...draft, runner, confirmRunner: true });
  assert.throws(() => settings(db, { ...saved, runner: { ...runner, test: ['other'] } }));
  const { result, basis } = runChecks(project, [], files, adapter);
  assert.equal(result.status, 'passed');
  assert.ok(runnerCurrent(project, ['lib.ts'], basis, adapter));
  assert.ok(!runnerCurrent(project, ['lib.ts'], basis, { inspect: () => ({ environment: 'v2' }) }));
  writeFileSync(file, 'changed');
  assert.ok(!runnerCurrent(project, ['lib.ts'], basis, adapter));
  assert.equal(runChecks(project, [], new Map([['.env', 'x']]), adapter).result.status, 'skipped');
  assert.equal(calls, 1);
});

test('候補の scripts 変更は以前の許可で起動しない', (t) => {
  const { repo } = setup(t, 'package.json', '{"scripts":{"test":"node --test"}}');
  const project = { id: 'p', directory: repo };
  const db = { projects: [project], activeProjectId: 'p', selectionRevision: 0 };
  const initial = settings(db);
  const runner = {
    runtime: 'docker',
    language: 'JavaScript',
    manager: 'npm',
    version: '22',
    cwd: '.',
    image: 'sha256:' + '1'.repeat(64),
    files: [],
    build: [],
    analysis: [],
    test: ['npm', 'test'],
    timeout: 10,
    detection: initial.detection.revision,
    approved: true,
  };
  settings(db, { ...initial, runner, confirmRunner: true });
  const files = new Map([['package.json', '{"scripts":{"test":"other"}}']]);
  const { result } = runChecks(project, [], files, {});
  assert.equal(result.status, 'skipped');
  assert.match(result.details[0], /再許可/);
});

test(
  '実 Docker の unittest が追跡テストと別の候補を読みテスト件数だけを返す',
  { skip: !process.env.ACH_TEST_PYTHON_IMAGE },
  (t) => {
    const { repo } = setup(
      t,
      'test_math.py',
      'import unittest\nfrom mathlib import Price\nclass TestPrice(unittest.TestCase):\n    def test_total(self):\n        self.assertEqual(Price([3, 7]).total(), 10)\n',
    );
    const project = { id: 'p', directory: repo };
    const db = { projects: [project], activeProjectId: 'p', selectionRevision: 0 };
    const initial = settings(db);
    const runner = {
      runtime: 'docker',
      language: 'Python',
      manager: 'pip',
      version: '3.11',
      cwd: '.',
      image: process.env.ACH_TEST_PYTHON_IMAGE,
      files: ['test_math.py'],
      build: [],
      analysis: ['python3', '-m', 'py_compile', 'mathlib.py'],
      test: ['python3', '-m', 'unittest', 'test_math'],
      timeout: 15,
      detection: initial.detection.revision,
      approved: true,
    };
    settings(db, { ...initial, runner, confirmRunner: true });
    const files = new Map([
      ['mathlib.py', 'class Price(list):\n    def total(self):\n        return sum(self)\n'],
    ]);
    const { result } = runChecks(project, [], files);
    assert.equal(result.status, 'passed', JSON.stringify(result));
    assert.ok(result.details.includes('Ran 1 test'));
  },
);
