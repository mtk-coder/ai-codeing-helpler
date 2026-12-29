import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
test('未導入でも手動導線を残し、Claude は設定有無だけを表示', async (t) => {
  const read = (name) =>
    readFileSync(new URL('../../../../front/pages/ai-settings/' + name, import.meta.url), 'utf8');
  const { window } = new JSDOM(read('ai-settings.html'), {
    runScripts: 'outside-only',
    url: 'http://localhost/ai-settings#demo',
  });
  t.after(() => window.close());
  window.api = async () => ({ state: 'missing', claudeConfigured: true });
  window.eval(read('ui.js').replace(/^import .*$/m, ''));
  await setImmediate();
  const get = (id) => window.document.getElementById(id);
  assert.match(get('state').textContent, /未導入/);
  assert.equal(get('login').hidden, true);
  assert.equal(get('claude').textContent, 'API キー設定済み');
  assert.equal(get('instructions').href, 'http://localhost/ai-rules.html#demo');
});
