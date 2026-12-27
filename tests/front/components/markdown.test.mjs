import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {renderMarkdown} from '../../../front/components/markdown.js';

test('Markdown rendering groups lists and clears the previous description', t=>{
  globalThis.document=new JSDOM().window.document;
  t.after(()=>{delete globalThis.document;});
  const article=globalThis.document.createElement('article');
  renderMarkdown(article,'# Title\n- one\n- **two**\n<img src=x>');
  assert.equal(article.querySelectorAll('ul li').length,2);
  assert.equal(article.querySelector('strong').textContent,'two');
  assert.equal(article.querySelector('img'),null);
  renderMarkdown(article,'');
  assert.equal(article.childElementCount,0);
});
