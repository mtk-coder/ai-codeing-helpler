import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountImpact } from '../../../../front/pages/design/spec-change.js';

test('分析中の仕様切替後に応答を表示しない', async (t) => {
  const dom = new JSDOM('<div></div>');
  globalThis.document = dom.window.document;
  t.after(() => {
    dom.window.close();
    delete globalThis.document;
  });
  const root = dom.window.document.querySelector('div');
  const pending = Promise.withResolvers();
  mountImpact(
    root,
    { id: 'SPEC-a', type: 'SPEC' },
    'A',
    () => pending.promise,
    () => true,
  );
  const done = root.querySelector('button').onclick();
  mountImpact(root, null);
  pending.resolve({ changes: [], missing: [], targets: [] });
  await done;
  assert.equal(root.textContent, '');
});
