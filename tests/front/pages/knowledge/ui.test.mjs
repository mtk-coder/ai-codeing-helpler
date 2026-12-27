import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
const html = readFileSync(
  new URL('../../../../front/pages/knowledge/knowledge.html', import.meta.url),
  'utf8',
);
const submit = (form) => form.onsubmit({ target: form, preventDefault() {} });
test('登録、検索、提案の編集・確認、重複と別表、追加拒否を区別する', async (t) => {
  globalThis.location = { hash: '#token' };
  t.after(() => delete globalThis.location);
  const { start } = await import('../../../../front/pages/knowledge/ui.js');
  const doc = new JSDOM(html).window.document;
  const posts = [];
  const entries = [];
  const checklists = ['A', 'B'].map((id) => ({ id, title: id, purpose: 'test' }));
  let failure;
  await start(doc, async (path, options) => {
    if (!options)
      return path.startsWith('/api/knowledge')
        ? { entries, projectId: 'P', name: 'demo' }
        : { checklists };
    const body = JSON.parse(options.body);
    if (path === '/api/knowledge') {
      entries.push({ ...body, id: 'K', specIds: [], proposal: '対策を確認' });
      return;
    }
    assert.equal(path, '/api/inspection');
    posts.push(body);
    if (failure) throw new Error(failure);
    const created = body.checklistId === 'B';
    return { created, item: { id: 'I', sourceKnowledgeId: created ? 'K' : 'previous' } };
  });
  const record = doc.querySelector('#record');
  record.elements.title.value = '<img>';
  record.elements.sourceId.value = 'R';
  record.elements.cause.value = '原因';
  record.elements.solution.value = '対策';
  await submit(record);
  assert.equal(doc.querySelector('h2').textContent, '<img>');
  assert.equal(doc.querySelector('img'), null);
  await submit(doc.querySelector('#search'));
  const form = doc.querySelector('section form');
  const status = form.querySelector('p');
  assert.equal(form.elements.text.value, '対策を確認');
  await submit(form);
  form.elements.checklistId.value = 'A';
  form.elements.text.value = ' 編集済み ';
  assert.equal(posts.length, 0);
  await submit(form);
  assert.deepEqual(posts[0], {
    action: 'addItem',
    projectId: 'P',
    checklistId: 'A',
    text: '編集済み',
    sourceKnowledgeId: 'K',
  });
  assert.match(status.textContent, /登録済み.*previous/);
  form.elements.checklistId.value = 'B';
  await submit(form);
  assert.equal(posts[1].checklistId, 'B');
  assert.match(status.textContent, /追加しました.*K/);
  for (failure of ['プロジェクト切替', '追加先削除']) {
    await submit(form);
    assert.equal(status.textContent, failure);
  }
});
