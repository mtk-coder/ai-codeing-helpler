import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {el} from '../../../front/utils/dom.js';

test('el adds text and class without interpreting HTML', t=>{
  globalThis.document=new JSDOM().window.document;
  t.after(()=>{delete globalThis.document;});
  const node=el('span','<img>','chip');
  assert.equal(node.outerHTML,'<span class="chip">&lt;img&gt;</span>');
});
