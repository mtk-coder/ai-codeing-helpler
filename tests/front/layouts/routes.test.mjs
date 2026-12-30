import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { availablePages } from '../../../app/server/web.mjs';
import { screens, route, resolveScreen } from '../../../front/layouts/routes.js';

test('公開ページと作業リンクがルート一覧にあり、往復できる', () => {
  const doc = readFileSync(new URL('../../../docs/routes.md', import.meta.url), 'utf8');
  const paths = availablePages();
  for (const path of paths) assert.ok(doc.includes('| `' + path + '` |'), path);
  for (const [path, entries] of screens) {
    assert.ok(paths.includes(path));
    for (const key of Object.keys(entries)) {
      const href = route(path, key);
      assert.ok(doc.includes('`' + href + '`'), href);
      const query = new URL(href, 'http://localhost').searchParams;
      assert.equal(resolveScreen(path, query), key);
      if (query.size)
        assert.equal(resolveScreen(path, new URLSearchParams(query + '&' + query)), null);
    }
  }
});
test('別画面用の工程やプロトタイプ名は無効', () => {
  for (const value of [
    'view=constructor',
    'view=__proto__',
    'step=impact',
    'view=',
    'view=list&step=request',
  ])
    assert.equal(resolveScreen('/tasks', new URLSearchParams(value)), null);
});
