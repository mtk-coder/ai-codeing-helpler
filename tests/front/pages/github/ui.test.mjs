import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';

test('設定案内と遅延した一覧の破棄', async (t) => {
  const read = (name) =>
    readFileSync(new URL('../../../../front/pages/github/' + name, import.meta.url), 'utf8');
  const { window } = new JSDOM(read('github.html'), { runScripts: 'outside-only' });
  t.after(() => window.close());
  let resolve;
  let state = { configured: false, version: 'a' };
  window.BroadcastChannel = class {
    postMessage() {}
  };
  window.api = async (_, options) =>
    options.body && JSON.parse(options.body).action === 'list'
      ? new Promise((r) => {
          resolve = r;
        })
      : state;
  window.eval(read('ui.js').replace(/^import .*$/m, ''));
  await setImmediate();
  const get = (id) => window.document.getElementById(id);
  assert.equal(get('account').textContent, 'GitHub App 未設定', get('notice').textContent);
  assert.ok(!get('missing').hidden && get('login').hidden);
  state = { configured: true, slug: 'sample-app', version: 'ready' };
  window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
  await setImmediate();
  assert.equal(
    get('install').firstChild.href,
    'https://github.com/apps/sample-app/installations/new',
  );
  assert.equal(get('login').textContent, 'GitHubと連携');
  assert.ok(get('setup').open && !get('login').hidden);
  state = { configured: true, login: 'sample', version: 'b' };
  window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
  await setImmediate();
  assert.equal(get('install').querySelector('a'), null);
  get('refresh').click();
  state = { configured: true, version: 'c' };
  get('logout').click();
  await setImmediate();
  resolve({
    version: 'b',
    login: 'sample',
    list: { page: 1, rows: [{ id: 5, name: 'team/repo' }] },
  });
  await setImmediate();
  assert.equal(get('results').textContent, '');
  assert.ok(get('workspace').hidden);
});
