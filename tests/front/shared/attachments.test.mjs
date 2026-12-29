import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setImmediate as settle } from 'node:timers/promises';
import { JSDOM } from 'jsdom';

test('MarkdownのHTMLや画像を文字として表示し、破棄後の遅延取込を無視する', async (t) => {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/#test' });
  const hooks = registerHooks({
    resolve(spec, context, next) {
      if (spec.startsWith('/static/'))
        return next(new URL('../../../front/' + spec.slice(8), import.meta.url).href, context);
      return next(spec, context);
    },
  });
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  globalThis.confirm = () => true;
  t.after(() => {
    hooks.deregister();
    dom.window.close();
    delete globalThis.document;
    delete globalThis.location;
    delete globalThis.confirm;
  });
  const { renderMarkdown, mountAttachments } = await import('../../../front/shared/attachments.js');
  const area = dom.window.document.querySelector('main');
  renderMarkdown(area, '# タイトル\n**強調** <img src="https://example.invalid">');
  assert.equal(area.querySelector('strong').textContent, '強調');
  assert.equal(area.querySelector('img'), null);
  const long = '長文'.repeat(100000);
  renderMarkdown(area, long);
  assert.equal(area.textContent, long);
  let called = false,
    release,
    count = 0;
  const list = [{ id: 'a', name: '原本.md', size: 6 }];
  t.mock.method(globalThis, 'fetch', async (path, opts) => {
    assert.equal(opts.headers.Authorization, 'Bearer test');
    if (path.includes('action=preview')) return Response.json({ text: '本文' });
    if (++count === 2)
      await new Promise((resolve) => {
        release = resolve;
      });
    return Response.json(list);
  });
  const dispose = mountAttachments(area, {
    projectId: 'p',
    kind: 'rule',
    ownerId: 'rule',
    onImport() {
      called = true;
    },
  });
  await settle();
  const click = (label) =>
    [...area.querySelectorAll('button')].find((b) => b.textContent === label).click();
  click('プレビュー');
  await settle();
  click('下書きに取り込む');
  dispose();
  release();
  await settle();
  assert.equal(called, false);
  assert.equal(area.textContent, '');
});
