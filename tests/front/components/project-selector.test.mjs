import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

test('登録後に選択と名前を安全に反映する', async (t) => {
  const dom = new JSDOM('<select id="app-project"></select><span id="app-project-status"></span>', {
    url: 'http://localhost/tasks#sample',
  });
  const { document } = dom.window;
  globalThis.document = document;
  globalThis.location = dom.window.location;
  const root = new URL('../../../front/', import.meta.url);
  const hooks = registerHooks({
    resolve(spec, context, next) {
      return next(spec.startsWith('/static/') ? new URL(spec.slice(8), root).href : spec, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    dom.window.close();
    delete globalThis.document;
    delete globalThis.location;
  });
  const state = { projects: [], activeProjectId: null };
  t.mock.method(globalThis, 'fetch', async (path) =>
    Response.json(path === '/api/pages' ? ['/tasks', '/projects'] : state),
  );
  const { initialProjects, showProjects } = await import(
    new URL('components/project-selector.js', root)
  );
  showProjects(await initialProjects());
  const select = document.querySelector('select');
  assert.ok(select.disabled);
  showProjects({ projects: [{ id: 'x', name: '<b>', directory: '/tmp' }], activeProjectId: 'x' });
  assert.equal(select.value, 'x');
  assert.equal(select.disabled, false);
  assert.equal(select.textContent, '<b> — /tmp');
});
