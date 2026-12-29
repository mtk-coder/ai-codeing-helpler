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
  const dialog = doc.querySelector('dialog');
  dialog.showModal = () => (dialog.open = true);
  dialog.close = () => (dialog.open = false);
  const confirm = () => dialog.querySelector('.primary').onclick();
  const posts = [];
  const entries = [];
  const checklists = ['A', 'B'].map((id) => ({ id, title: id, purpose: 'test', items: [] }));
  let failure;
  const request = async (path, options) => {
    if (path === '/api/projects') return projects();
    if (!options)
      return path.startsWith('/api/knowledge')
        ? { entries, projectId: 'P', name: 'demo' }
        : {
            projectId: 'P',
            checklists,
            inspections: [
              { id: 'R', purpose: 'review', items: [{ status: 'fail', text: '必須入力' }] },
            ],
          };
    const body = JSON.parse(options.body);
    if (path === '/api/knowledge') {
      entries.push({ ...body, id: 'K', specIds: [], proposal: '対策を確認' });
      return;
    }
    assert.equal(path, '/api/inspection');
    posts.push(body);
    if (failure) throw new Error(failure);
    const created = body.checklistId === 'B';
    const item = {
      id: 'I-' + body.checklistId,
      text: body.text,
      sourceKnowledgeId: created ? 'K' : 'previous',
    };
    checklists.find((list) => list.id === body.checklistId).items.push(item);
    return { created, item };
  };
  await start(doc, request);
  const record = doc.querySelector('#record');
  record.elements.title.value = '<img>';
  record.elements.sourceId.value = 'R';
  record.elements.cause.value = '原因';
  record.elements.solution.value = '対策';
  await submit(record);
  assert.equal(doc.querySelector('h2').textContent, '<img>');
  assert.equal(doc.querySelector('img'), null);
  assert.match(doc.querySelector('.source').textContent, /必須入力/);
  await submit(doc.querySelector('#search'));
  const form = doc.querySelector('section form');
  const status = form.querySelector('p');
  assert.equal(form.elements.text.value, '対策を確認');
  await submit(form);
  form.elements.checklistId.value = 'A';
  form.elements.text.value = ' 編集済み ';
  assert.equal(posts.length, 0);
  await submit(form);
  assert.equal(posts.length, 0);
  assert.match(dialog.textContent, /編集済み/);
  dialog.querySelector('button').click();
  assert.equal(dialog.open, false);
  assert.equal(posts.length, 0);
  await submit(form);
  await confirm();
  assert.deepEqual(posts[0], {
    action: 'addItem',
    projectId: 'P',
    checklistId: 'A',
    text: '編集済み',
    sourceKnowledgeId: 'K',
  });
  assert.match(status.textContent, /登録済み.*previous/);
  assert.equal(doc.querySelector('.added').textContent, '');
  form.elements.checklistId.value = 'B';
  await submit(form);
  await confirm();
  assert.equal(posts[1].checklistId, 'B');
  assert.match(status.textContent, /追加しました.*K/);
  assert.match(doc.querySelector('.added').textContent, /B.*I-B.*編集済み/);
  checklists[0].items.push({ id: 'I-C', sourceKnowledgeId: 'K', text: '別の確認事項' });
  const reloaded = new JSDOM(html).window.document;
  await start(reloaded, request);
  const added = reloaded.querySelector('.added');
  assert.equal(added.children.length, 2);
  assert.match(added.textContent, /A.*I-C.*別の確認事項/);
  assert.match(added.textContent, /B.*I-B.*編集済み/);
  assert.doesNotMatch(added.textContent, /I-A/);
  for (failure of ['プロジェクト切替', '追加先削除']) {
    await submit(form);
    await confirm();
    assert.equal(status.textContent, failure);
  }
});
function projects() {
  return {
    activeProjectId: 'P',
    projects: [
      {
        id: 'P',
        name: 'demo',
        records: ['R', 'SEC-1', 'TEST-1', 'TEST-2', 'RUN-1', 'RUN-2'].map((id) => ({
          id,
          title: id,
          specIds: ['SPEC-1'],
        })),
      },
    ],
  };
}

async function mount(t, request) {
  globalThis.location = { hash: '#token' };
  t.after(() => delete globalThis.location);
  const { start } = await import('../../../../front/pages/knowledge/ui.js');
  const doc = new JSDOM(html, { url: 'http://localhost/knowledge#token' }).window.document;
  await start(doc, request);
  return doc;
}

test('未選択なら登録を閉じてプロジェクト管理へ案内する', async (t) => {
  const calls = [];
  const doc = await mount(t, async (path) => {
    calls.push(path);
    return { activeProjectId: null, projects: [] };
  });
  assert.deepEqual(calls, ['/api/projects']);
  assert.equal(doc.querySelector('#workspace').hidden, true);
  assert.equal(doc.querySelector('#projects').pathname, '/projects');
  assert.equal(doc.querySelector('#projects').hidden, false);
});

test('追跡可能な失敗と指摘を絞り込み、観点表の障害時にも検索できる', async (t) => {
  const calls = [];
  const doc = await mount(t, async (path) => {
    calls.push(path);
    if (path === '/api/projects') return projects();
    if (path.startsWith('/api/inspection')) throw new Error('障害');
    if (path.startsWith('/api/security'))
      return { projectId: 'P', results: [{ id: 'SEC-1', findings: [{ reason: '権限' }] }] };
    if (path.startsWith('/api/testing'))
      return {
        projectId: 'P',
        cases: [
          { id: 'TEST-1', status: 'failed', needsReview: false },
          {
            id: 'TEST-2',
            status: 'failed',
            needsReview: true,
            runs: [
              { id: 'RUN-1', status: 'failed' },
              { id: 'RUN-2', status: 'passed' },
              { id: 'RUN-3', status: 'failed' },
            ],
          },
        ],
      };
    return { projectId: 'P', entries: [] };
  });
  const { category, sourceId } = doc.querySelector('#record').elements;
  function options(value) {
    category.value = value;
    category.onchange();
    return Array.from(sourceId.options, (o) => o.value);
  }
  assert.deepEqual(options('test'), ['', 'TEST-1', 'RUN-1']);
  sourceId.value = 'RUN-1';
  assert.deepEqual(options('security'), ['', 'SEC-1']);
  assert.equal(sourceId.value, '');
  assert.equal(sourceId.required, true);
  assert.deepEqual(options('ai'), ['', 'SEC-1', 'TEST-1', 'RUN-1']);
  assert.equal(sourceId.required, false);
  assert.match(doc.querySelector('#warning').textContent, /取得できません/);
  const search = doc.querySelector('#search');
  search.elements.q.value = 'SPEC-1';
  await submit(search);
  assert.match(doc.querySelector('#count').textContent, /該当/);
  assert.ok(calls.includes('/api/knowledge?projectId=P&q=SPEC-1'));
  assert.ok(calls.every((path) => !path.includes('token')));
});

test('検索中に選択先が変われば旧応答と入力を破棄し、旧画面の保存を拒む', async (t) => {
  const data = projects();
  const pending = Promise.withResolvers();
  const ready = Promise.withResolvers();
  let delay = false;
  const writes = [];
  const doc = await mount(t, async (path, options) => {
    if (options) writes.push(path);
    if (path === '/api/projects') return data;
    if (delay && path.startsWith('/api/knowledge')) {
      ready.resolve();
      return pending.promise;
    }
    return { projectId: 'P', entries: [], checklists: [] };
  });
  delay = true;
  const form = doc.querySelector('#record');
  form.elements.title.value = '旧入力';
  const run = submit(doc.querySelector('#search'));
  await ready.promise;
  data.activeProjectId = 'Q';
  pending.resolve({ projectId: 'P', entries: [{ title: '旧事例' }] });
  await run;
  assert.equal(doc.querySelector('#workspace').hidden, true);
  assert.equal(form.elements.title.value, '');
  assert.equal(doc.querySelector('#results').textContent, '');
  assert.match(doc.querySelector('#status').textContent, /切り替わり/);
  await submit(form);
  assert.deepEqual(writes, []);
});
