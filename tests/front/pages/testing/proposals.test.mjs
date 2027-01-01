import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { setupProposals, resetProposals } from '../../../../front/pages/testing/proposals.js';

test('案件の変更後に遅延応答の本文を表示しない。オフなら候補操作を停止', async () => {
  const doc = new JSDOM(
    readFileSync(new URL('../../../../front/pages/testing/testing.html', import.meta.url), 'utf8'),
  ).window.document;
  const get = (id) => doc.getElementById(id);
  for (const name of ['changeId', 'designId'])
    get('generate').elements[name].append(new doc.defaultView.Option(name, name));
  const records = ['changeId', 'designId'].map((id) => ({ id, specIds: ['SPEC-1'] }));
  let active = true;
  const request = async () => ({ candidates: [{ title: '旧案件' }] });
  setupProposals(doc, records, true, request, 'A', () => active);
  assert.equal(get('preview').disabled, false);
  const pending = get('preview').onclick();
  active = false;
  resetProposals(doc);
  get('builder').open = false;
  await pending;
  assert.equal(get('builder').open, false);
  assert.equal(get('candidates').textContent, '');
  assert.equal(get('register').hidden, true);
  setupProposals(doc, records, false, request, 'B', () => true);
  assert.equal(get('preview').disabled, true);
  assert.match(get('proposal-status').textContent, /オフ/);
});
