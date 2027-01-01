import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { root } from '../../../helpers/front.mjs';

// 配布用のビルドに頼らず、いまのソースをその場でまとめて確かめる。
const [bundle] = buildSync({
  entryPoints: [fileURLToPath(new URL('pages/review/dashboard.jsx', root))],
  bundle: true,
  format: 'iife',
  write: false,
  logLevel: 'silent',
}).outputFiles;
const html = readFileSync(new URL('pages/review/dashboard.html', root), 'utf8');

test('案件が替わったら、前の案件のタブ・検索・遅い応答を引き継がない', async (t) => {
  const dom = new JSDOM(html, { url: 'http://localhost/#sample', runScripts: 'outside-only' });
  const { window } = dom;
  const { document } = window;
  t.after(() => window.close());
  // 円の描画先の canvas は JSDOM にない。
  window.HTMLCanvasElement.prototype.getContext = () =>
    new Proxy({}, { get: () => () => {}, set: () => true });
  let active = 'p';
  let held;
  const project = (id) => ({
    projectId: id,
    gitRoot: '/repo',
    selectionRevision: 0,
    impacts: {},
    changes: [],
    tasks: [
      { id: id + '1', title: id + 'の作業', status: 'pending' },
      { id: id + '2', title: id + 'の完了', status: 'done' },
    ],
  });
  window.fetch = async (path) => {
    const id = active;
    if (path.startsWith('/api/implementation') && held) await held.promise;
    const data = path.startsWith('/api/implementation')
      ? project(id)
      : { activeProjectId: id, gitRoot: '/repo', selectionRevision: 0, plan: null };
    return { ok: true, json: async () => data };
  };
  const nav = document.getElementById('app-nav');
  const publish = (projectState) => {
    Object.assign(nav.dataset, { projectState, activeProjectId: active });
    document.dispatchEvent(new window.Event('ach:project-state'));
  };
  const until = async (check) => {
    for (let i = 0; i < 200; i++) {
      if (check()) return;
      await setTimeout(10);
    }
    assert.fail(document.querySelector('.review-dashboard > header').textContent);
  };
  const names = () => [...document.querySelectorAll('tbody a')].map((a) => a.textContent).join();
  const selected = () => document.querySelector('[role=tab][aria-selected=true]')?.dataset.tab;
  window.eval(bundle.text);
  publish('ready');
  await until(() => names() === 'pの作業');
  document.querySelector('[data-tab=done]').click();
  await until(() => names() === 'pの完了');

  // 同じ案件の再確認では、見ていたタブを保つ。
  publish('loading');
  publish('ready');
  await until(() => names() === 'pの完了');

  held = Promise.withResolvers();
  const late = held;
  publish('ready');
  held = undefined;
  active = 'q';
  publish('ready');
  await until(() => names().startsWith('q'));
  assert.equal(names(), 'qの作業');
  assert.equal(selected(), 'active');
  late.resolve();
  await setTimeout(50);
  assert.equal(names(), 'qの作業');
  assert.doesNotMatch(document.body.textContent, /pの/);
});
