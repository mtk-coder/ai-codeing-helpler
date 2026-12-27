import {test} from 'node:test';
import assert from 'node:assert/strict';
import { setup, launch } from '../../helpers/review.mjs';

test('review page serves its styles and scripts without an API token', async t=>{
  const {repo}=setup(t);
  const {url}=await launch(t,repo);
  const request=path=>fetch(new URL(path,url));
  const html=await (await request('/')).text();
  assert.match(html,/承認してこの工程を適用/);
  for(const path of ['/shared/base.css','/ui.css']){
    assert.ok(html.includes('href="'+path+'"'));
    const css=await request(path);
    assert.equal(css.status,200);
    assert.match(css.headers.get('content-type'),/^text\/css/);
  }
  const js=await (await request('/ui.js')).text();
  assert.match(js,/approved:true/);
  for(const path of ['/static/api/client.js','/static/components/markdown.js','/static/utils/dom.js']){
    const module=await request(path);
    assert.equal(module.status,200);
    assert.match(module.headers.get('content-type'),/^text\/javascript/);
  }
});
