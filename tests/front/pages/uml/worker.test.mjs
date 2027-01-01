import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kinds } from '../../../../app/services/design/uml.mjs';
import { draw } from '../../../../front/pages/uml/worker.js';

test('8種のひな形がすべて描画でき、種類と警告が想定どおり', async () => {
  for (const { key, types, template } of kinds) {
    const result = await draw(template);
    assert.equal(result.error, undefined, key);
    assert.ok(types.includes(result.diagramType), key + ' ' + result.diagramType);
    assert.deepEqual(result.warnings, [], key);
  }
});

test('構文エラーの位置、設定の指定、未対応の種類、大きすぎる図を区別する', async () => {
  const broken = await draw('flowchart LR\n  A -->');
  assert.deepEqual([broken.error.code, broken.error.line], ['SYNTAX', 2]);
  for (const [text, line] of [
    ['flowchart LR\n%%{init: {"securityLevel":"loose"}}%%\nA-->B', 2],
    ['---\nconfig:\n  theme: forest\n---\nflowchart LR\nA-->B', 1],
    ['%% memo\n---\nconfig:\n  theme: forest\n---\nflowchart LR\nA-->B', 2],
    ['\uFEFF%% a\n\n  %% b\n  ---\n  config:\n    theme: forest\n  ---\nflowchart LR\nA-->B', 4],
    ['%% memo\n---\ntitle: x\nflowchart LR\nA-->B', 2],
  ])
    assert.deepEqual((await draw(text)).error, { code: 'CONFIG', line });
  // 図の本文にある --- は設定ではない。
  for (const text of ['%% memo\nflowchart LR\nA---B', 'stateDiagram-v2\nstate A {\n[*] --> b\n--\n[*] --> c\n}'])
    assert.equal((await draw(text)).error, undefined);
  assert.equal((await draw('gantt\ntitle x')).error.code, 'UNSUPPORTED_DIAGRAM');
  const edges = Array.from({ length: 501 }, (_, i) => `N${i}-->N${i + 1}`).join('\n');
  assert.equal((await draw('flowchart LR\n' + edges)).error.code, 'LIMIT');
  assert.equal((await draw('flowchart LR\n%% ' + 'x'.repeat(50000))).error.code, 'LIMIT');
});

test('リンク・外部画像・クリックの指定を出力に含めず、警告を返す', async () => {
  const result = await draw(
    'flowchart LR\nA-->B\nclick A "https://example.invalid"\nclick B call run()\nA@{ img: "https://example.invalid/a.png" }',
  );
  assert.ok(result.warnings.includes('URL_REFUSED'));
  assert.ok(result.warnings.includes('CALLBACK_IGNORED'));
  assert.doesNotMatch(result.svg, /href|<image|<script/);
});
