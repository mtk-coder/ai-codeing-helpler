import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

test('保存先の明示確認前は変更できない', () => {
  const page = new JSDOM(
    readFileSync(
      new URL('../../../../front/pages/settings/settings.html', import.meta.url),
      'utf8',
    ),
  );
  const doc = page.window.document;
  assert.ok(doc.querySelector('#choose-store').disabled);
  assert.ok(doc.querySelector('#move-store').closest('[hidden]'));
  assert.ok(doc.querySelector('#cancel-store'));
  page.window.close();
});
