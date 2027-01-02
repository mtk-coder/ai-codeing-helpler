import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { frontPage, root } from '../../../helpers/front.mjs';
import { kinds } from '../../../../app/services/design/uml.mjs';

test('8種のタブを登録状況と未保存つきで並べ、切り替えても入力と対象を混ぜない', async (t) => {
  const html = readFileSync(new URL('pages/uml/uml.html', root), 'utf8');
  const dom = frontPage(t, html, 'http://localhost/uml?view=class#sample');
  const { window } = dom;
  const { document } = window;
  Object.assign(globalThis, {
    Option: window.Option,
    confirm: () => true,
    Worker: class {
      postMessage({ id }) {
        setTimeout(() => this.onmessage({ data: { id, error: { code: 'SYNTAX' } } }));
      }
      terminate() {}
    },
  });
  t.after(() => {
    for (const key of ['Option', 'confirm', 'Worker']) delete globalThis[key];
  });
  const diagrams = [{ id: 'UML-1', kind: 'class', title: '会員', content: 'x', revision: 'r1' }];
  const posts = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path.startsWith('/api/design?')) assert.fail('開くまで過去の版を読まない');
    if (path.startsWith('/api/ai-settings')) return Response.json({ claudeConfigured: true });
    if (options.method !== 'POST')
      return Response.json({ projectId: 'A', name: '合成', version: '0/0', kinds, diagrams, enabled: true, sources: [] });
    const body = JSON.parse(options.body);
    posts.push(body);
    if (body.revision === 'r1') return Response.json({ error: '別の画面で更新' }, { status: 409 });
    return Response.json({ id: 'UML-2', kind: body.kind, title: body.title, content: body.content, revision: 'n' });
  });
  const nav = document.getElementById('app-nav');
  Object.assign(nav.dataset, { projectState: 'ready', activeProjectId: 'A' });
  const wait = () => new Promise((resolve) => setTimeout(resolve, 20));
  await import('../../../../front/pages/uml/ui.js');
  await wait();
  const tab = (key) => document.getElementById('uml-tab-' + key);
  const panel = (key) => document.getElementById('uml-panel-' + key);
  const show = (detail) => document.dispatchEvent(new window.CustomEvent('ach:screen', { detail }));
  assert.equal(document.querySelectorAll('[role=tab]').length, 8);
  assert.equal(document.querySelectorAll('[required]').length, 0);
  assert.equal(tab('class').getAttribute('aria-selected'), 'true');
  assert.match(tab('class').textContent, /クラス図 登録済み 1件/);
  assert.match(tab('state').textContent, /未登録/);
  assert.deepEqual([...document.querySelectorAll('[role=tabpanel]:not([hidden])')].map((n) => n.id), ['uml-panel-class']);
  const type = (key, value) => {
    const field = panel(key).querySelector('form:not([hidden]) textarea');
    field.value = value;
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  type('class', '未保存の内容');
  show('state');
  assert.match(tab('class').textContent, /未保存/);
  const submit = (key) =>
    panel(key)
      .querySelector('form:not([hidden])')
      .dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  submit('state');
  await wait();
  assert.deepEqual(posts[0], { projectId: 'A', action: 'create', kind: 'state', title: '', content: '' });
  assert.match(panel('state').textContent, /「未登録」のまま/);
  assert.match(tab('state').textContent, /未登録/);
  show('class');
  assert.equal(panel('class').querySelector('textarea').value, '未保存の内容');
  diagrams[0] = { ...diagrams[0], content: '別画面の内容', revision: 'r2' };
  submit('class');
  await wait();
  assert.match(panel('class').querySelector('.uml-conflict').textContent, /別画面の内容/);
  assert.equal(panel('class').querySelector('textarea').value, '未保存の内容');
  [...panel('class').querySelectorAll('.uml-conflict button')].at(-1).click();
  await wait();
  assert.deepEqual([posts.at(-1).revision, posts.at(-1).content], ['r2', '未保存の内容']);
  nav.dataset.activeProjectId = 'B';
  const count = posts.length;
  submit('class');
  await wait();
  assert.equal(posts.length, count);
  assert.match(panel('class').textContent, /プロジェクトが変わりました/);
});
