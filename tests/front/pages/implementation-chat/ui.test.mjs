import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { setImmediate as flush } from 'node:timers/promises';

const file = (name) =>
  readFileSync(
    new URL('../../../../front/pages/implementation-chat/' + name, import.meta.url),
    'utf8',
  );
const source = file('ui.js')
  .replace(/^import .*;/, 'const request=window.request;')
  .replace("import('/shared/chat-approval.js')", 'window.approval()');
function history(id) {
  return {
    projectId: 'p',
    instructions: [{ id, taskId: id, instruction: '依頼 ' + id, ai: 'Claude' }],
    results: [
      {
        resultId: 'result-' + id,
        instructionId: id,
        analysisId: 'previous',
        status: 'success',
        text: JSON.stringify({ patch: '<img>', blocks: [{ reason: '確認' }] }),
        targetPaths: ['a'],
        changeIds: [],
      },
    ],
  };
}
function setup(t, override = () => {}, mount = () => () => {}) {
  const dom = new JSDOM(file('implementation-chat.html'), {
    url: 'http://localhost/implementation-chat#local',
    runScripts: 'outside-only',
  });
  const w = dom.window;
  t.after(() => w.close());
  const $ = (id) => w.document.getElementById(id);
  Object.assign($('app-nav').dataset, { projectState: 'ready', activeProjectId: 'p' });
  const tasks = ['a', 'b'].map((id) => ({ id, title: id, ruleIds: ['r'], ruleSource: 'task' }));
  const handlers = {
    '/api/ai-rules/instructions?tracked': { projectId: 'p', paths: ['a', 'b'] },
    '/api/projects': { activeProjectId: 'p' },
    '/api/ai-settings': { state: 'ready', claudeConfigured: true },
    '/api/ai-rules': {
      projectId: 'p',
      name: '案件',
      tasks,
      templates: [{ id: 't', title: '雛形' }],
      rules: [{ id: 'r', title: '規約' }],
      targets: { a: ['a'], b: ['b'] },
    },
    '/api/implementation': { projectId: 'p', tasks, impacts: { a: { id: 'current' } } },
  };
  const calls = [];
  w.request = async (path, options) => {
    const body = options.body && JSON.parse(options.body);
    if (body) calls.push(body);
    return override(path, body) ?? handlers[path] ?? history(path.at(-1));
  };
  w.approval = async () => ({ mountChatApproval: mount });
  w.eval("'use strict';\n" + source);
  return { $, w, calls, handlers };
}
test('タスク変更で遅延した履歴と承認部品を破棄し結果の分析IDを渡す', async (t) => {
  const pending = Promise.withResolvers();
  let late = false;
  const mounted = [];
  const { $, w } = setup(
    t,
    (path) => (late && path.endsWith('=b') ? pending.promise : undefined),
    (_, data) => {
      mounted.push(data.analysisId);
      return () => mounted.push('破棄');
    },
  );
  await flush();
  $('implement').click();
  await flush();
  assert.deepEqual(mounted, ['previous']);
  assert.equal($('history').querySelector('img'), null);
  assert.ok($('rules').querySelector('input').checked);
  late = true;
  $('task').value = 'b';
  $('task').onchange();
  await flush();
  $('task').value = 'a';
  $('task').onchange();
  await flush();
  pending.resolve(history('b'));
  await flush();
  assert.deepEqual(mounted, ['previous', '破棄', 'previous']);
  assert.doesNotMatch($('history').textContent, /依頼 b/);
  const load = Promise.withResolvers();
  w.approval = () => load.promise;
  $('reload').click();
  await flush();
  $('app-nav').dataset.projectState = 'switching';
  w.document.dispatchEvent(new w.Event('ach:project-state'));
  load.resolve({ mountChatApproval: () => mounted.push('古い部品') });
  await flush();
  assert.equal($('history').textContent, '');
  assert.equal($('approval').textContent, '');
  assert.equal(mounted.at(-1), '破棄');
});
test('設定の再取得で入力を保持し、IME・送信中の連打と送信失敗時の再送を防ぐ', async (t) => {
  const { $, w, calls, handlers } = setup(t, (_, body) => {
    if (body?.action === 'preview') return { previewId: 'v' };
    if (body?.action === 'providerPreview')
      return {
        confirmation: 'ok',
        analysisId: 'current',
        payload: { model: 'mock' },
        targetPaths: ['a'],
      };
    if (body?.action === 'send') throw new Error('hidden');
  });
  handlers['/api/ai-settings'].state = 'missing';
  await flush();
  $('implement').click();
  $('request').value = '依頼';
  $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.ok($('preview').disabled);
  assert.match($('missing').textContent, /AI接続/);
  handlers['/api/ai-settings'].state = 'ready';
  $('reload').click();
  await flush();
  assert.equal($('request').value, '依頼');
  $('targets').querySelector('input').click();
  $('request').dispatchEvent(
    new w.KeyboardEvent('keydown', { ctrlKey: true, key: 'Enter', isComposing: true }),
  );
  await flush();
  assert.equal(calls.length, 0);
  $('preview').click();
  await flush();
  $('send').click();
  $('send').click();
  await flush();
  assert.deepEqual(
    calls.map((c) => c.action),
    ['preview', 'providerPreview', 'send'],
  );
  assert.ok($('confirmation').hidden);
  assert.equal($('request').value, '依頼');
  assert.match($('status').textContent, /再送せず/);
  assert.doesNotMatch($('status').textContent, /hidden/);
});
