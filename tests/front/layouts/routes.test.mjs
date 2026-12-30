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
test('実装の入口は一つで、従来の段階も同じ会話に解決する', () => {
  const path = '/implementation-chat';
  assert.equal(route(path), path);
  for (const step of ['request', 'choose', 'approve']) {
    assert.equal(resolveScreen(path, new URLSearchParams({ step })), 'chat');
  }
  assert.equal(resolveScreen(path, new URLSearchParams('step=request&step=approve')), null);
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
