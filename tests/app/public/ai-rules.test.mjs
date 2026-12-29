import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';

test('画面でAIと規約を選択し確認した本文だけを記録する', async (t) => {
  const read = (ext) =>
    readFileSync(new URL('../../../app/public/ai-rules.' + ext, import.meta.url), 'utf8');
  const { window } = new JSDOM(read('html'), {
    url: 'http://localhost/ai-rules.html#token',
    runScripts: 'outside-only',
  });
  t.after(() => window.close());
  const $ = (id) => window.document.getElementById(id);
  const posts = [];
  let rejectPreview = false,
    loseRecord = false;
  window.fetch = async (path, options) => {
    if (rejectPreview) return { ok: false, status: 409, json: () => ({ error: '記録不能' }) };
    assert.equal(options.headers.Authorization, 'Bearer token');
    if (options.body) posts.push(JSON.parse(options.body));
    if (loseRecord && posts.at(-1)?.action === 'record') throw new Error('network');
    return {
      ok: true,
      json: () => ({
        activeProjectId: 'P',
        projectId: 'P',
        name: '<img>',
        tasks: [{ id: 'TASK-a', title: '作業' }],
        rules: [{ id: 'R', title: '規約' }],
        templates: [{ id: 'T', title: '雛形' }],
        instruction: '確認本文',
        previewId: 'preview-id',
        instructions: [],
      }),
    };
  };
  const client = readFileSync(new URL('../../../front/api/client.js', import.meta.url), 'utf8');
  window.clientModule = window.eval(client.replace('export ', '') + '\n;({api})');
  window.eval(read('js').replace("import($('client').href)", 'window.clientModule'));
  await setImmediate();
  assert.equal($('project').textContent, '<img>');
  $('ai').value = 'Claude';
  $('rules').querySelector('input').click();
  $('request').value = 'あ'.repeat(700);
  $('allowed').value = 'src/\nREADME.md';
  $('compose').requestSubmit();
  await setImmediate();
  assert.equal($('preview').value, '確認本文');
  $('request').dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.ok($('record').disabled);
  $('compose').requestSubmit();
  await setImmediate();
  $('record').click();
  await setImmediate();
  assert.deepEqual(posts.at(-1), { ...posts[0], action: 'record', previewId: 'preview-id' });
  assert.ok(Buffer.byteLength(JSON.stringify(posts.at(-1))) <= 4096);
  assert.deepEqual(posts[0].policy.allowedPaths, ['src/', 'README.md']);
  assert.equal(posts[0].ai, 'Claude');
  assert.deepEqual(posts[0].ruleIds, ['R']);
  assert.equal($('notice').textContent, '指示を記録しました。');
  // 入力変更直前のプレビュー応答は破棄する。
  $('compose').requestSubmit();
  $('request').dispatchEvent(new window.Event('input', { bubbles: true }));
  await setImmediate();
  assert.equal($('preview').value, '');
  assert.ok($('record').disabled);
  rejectPreview = true;
  $('compose').requestSubmit();
  await setImmediate();
  assert.equal($('preview').value, '');
  assert.ok($('record').disabled);
  assert.equal($('feedback').textContent, '記録不能');
  rejectPreview = false;
  loseRecord = true;
  $('compose').requestSubmit();
  await setImmediate();
  $('record').click();
  $('record').click();
  await setImmediate();
  assert.match($('notice').textContent, /再読込/);
  assert.ok($('compose').inert);
  assert.equal(posts.filter((p) => p.action === 'record').length, 2);
});
