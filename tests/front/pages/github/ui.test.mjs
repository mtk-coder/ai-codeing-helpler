import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';

const inline = (_, names, name) =>
  'const ' + names + '=(()=>{' +
  readFileSync(new URL('../../../../front/shared/' + name, import.meta.url), 'utf8').replace(/^export /gm, '') +
  ';return ' + names + ';})();';
const source = (text) =>
  text
    .replace(/^import .*client.js';$/m, '')
    .replace(/^import (.*) from '\/static\/shared\/(.*)';$/gm, inline);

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
  window.eval(source(read('ui.js')));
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

test('リポジトリ画面だけで許可済み候補の照合を依頼し、自動では紐付けない', async (t) => {
  const read = (name) =>
    readFileSync(new URL('../../../../front/pages/github/' + name, import.meta.url), 'utf8');
  const { window } = new JSDOM(read('github.html'), {
    runScripts: 'outside-only',
    url: 'http://localhost/github?view=connect',
  });
  t.after(() => window.close());
  const actions = [];
  window.BroadcastChannel = class { postMessage() {} };
  window.api = async (_, options) => {
    const state = { configured: true, version: 'v', login: 'sample' };
    if (!options.body) return state;
    actions.push(JSON.parse(options.body).action);
    return { ...state, candidates: true, list: { rows: [{ id: 5, name: 'team/repo' }], page: 1 } };
  };
  window.eval(source(read('ui.js')));
  await setImmediate();
  assert.deepEqual(actions, []);
  window.document.body.dataset.view = 'repositories';
  await setImmediate();
  assert.deepEqual(actions, ['suggest']);
  assert.match(window.document.getElementById('notice').textContent, /候補/);
  assert.equal(window.document.getElementById('detail').textContent, '');
});
