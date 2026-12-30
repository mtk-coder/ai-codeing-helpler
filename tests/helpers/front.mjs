import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

export const root = new URL('../../front/', import.meta.url);

export function frontPage(t, html, url = 'http://localhost/#sample') {
  const dom = new JSDOM(html, { url });
  const { document, location } = dom.window;
  Object.assign(globalThis, { document, location });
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
  return dom;
}

export function navigationPage(t, html) {
  const dom = frontPage(t, html, 'http://localhost/tasks#sample');
  const state = { projects: [], activeProjectId: null };
  t.mock.method(globalThis, 'fetch', async (path) =>
    Response.json(path === '/api/pages' ? ['/tasks', '/projects'] : state),
  );
  return dom.window.document;
}
