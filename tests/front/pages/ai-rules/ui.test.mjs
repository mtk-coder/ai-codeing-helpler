import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import * as viewModule from '../../../../front/pages/ai-rules/view.js';

async function setup(t, state = 'ready', overrides = {}) {
  const read = (file) =>
    readFileSync(new URL('../../../../front/pages/ai-rules/' + file, import.meta.url), 'utf8');
  const { window } = new JSDOM(read('ai-rules.html'), {
    url: 'http://localhost/ai-rules.html#token',
    runScripts: 'outside-only',
  });
  t.after(() => window.close());
  const $ = (id) => window.document.getElementById(id);
  const nav = $('app-nav').dataset;
  nav.projectState = state;
  nav.activeProjectId = state === 'ready' ? 'P' : '';
  const copies = [];
  Object.defineProperty(window.navigator, 'clipboard', {
    value: { writeText: async (value) => copies.push(value) },
  });
  const posts = [];
  const flags = { rejectPreview: false, loseRecord: false };
  window.fetch = async (path, options) => {
    if (flags.rejectPreview && path.endsWith('instructions'))
      return { ok: false, status: 409, json: () => ({ error: '記録不能' }) };
    assert.equal(options.headers.Authorization, 'Bearer token');
    if (options.body) posts.push(JSON.parse(options.body));
    if (flags.loseRecord && options.body && posts.at(-1)?.action === 'record')
      throw new Error('network');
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
        ...overrides,
      }),
    };
  };
  const client = readFileSync(new URL('../../../../front/api/client.js', import.meta.url), 'utf8');
  window.clientModule = window.eval(client.replace('export ', '') + '\n;({api})');
  window.viewModule = viewModule;
  window.eval(
    read('ui.js')
      .replace("import { createView, statuses } from '/static/pages/ai-rules/view.js';",
        'const { createView, statuses } = window.viewModule;')
      .replace("import($('client').href)", 'window.clientModule'),
  );
  await setImmediate();
  return { window, $, posts, flags, copies, nav };
}

test('画面でAIと規約を選択し確認した本文だけを記録する', async (t) => {
  const { window, $, posts, flags } = await setup(t);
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
  flags.rejectPreview = true;
  $('compose').requestSubmit();
  await setImmediate();
  assert.equal($('preview').value, '');
  assert.ok($('record').disabled);
  assert.equal($('feedback').textContent, '記録不能');
  flags.rejectPreview = false;
  flags.loseRecord = true;
  $('compose').requestSubmit();
  await setImmediate();
  $('record').click();
  $('record').click();
  await setImmediate();
  assert.match($('notice').textContent, /再読込/);
  assert.ok($('compose').inert);
  assert.equal(posts.filter((p) => p.action === 'record').length, 2);
});

async function prepared(t) {
  const ui = await setup(t);
  const { $ } = ui;
  $('rules').querySelector('input').click();
  $('request').value = '確認する';
  $('allowed').value = 'src/';
  $('compose').requestSubmit();
  await setImmediate();
  assert.equal($('preview').value, '確認本文');
  return ui;
}

for (const changeProject of [false, true]) {
  test(
    '記録後の履歴照合中に復帰し、' +
      (changeProject ? '別対象なら停止する' : '同じ対象なら履歴だけ再取得する'),
    async (t) => {
      const { window, $, posts, nav } = await prepared(t);
      const fetch = window.fetch;
      const delayed = Promise.withResolvers();
      let reads = 0;
      let hold = false;
      window.fetch = (path, options) => {
        if (path.includes('/instructions?')) {
          reads++;
          hold = reads === 1;
          return Response.json({
            projectId: 'P',
            instructions: [
              {
                id: 'I',
                ai: 'Codex',
                createdAt: '2026-12-29T00:00:00Z',
                instruction: hold ? '遅延した履歴' : '確認本文',
              },
            ],
          });
        }
        if (path === '/api/projects' && hold) {
          hold = false;
          return delayed.promise;
        }
        if (path === '/api/projects' && changeProject && reads)
          return Response.json({ activeProjectId: 'B' });
        return fetch(path, options);
      };
      $('record').click();
      await setImmediate();
      assert.match($('history').textContent, /読込中/);
      window.dispatchEvent(new window.Event('blur'));
      if (changeProject) nav.activeProjectId = 'B';
      window.dispatchEvent(new window.Event('focus'));
      await setImmediate();
      assert.equal(reads, changeProject ? 1 : 2);
      delayed.resolve(Response.json({ activeProjectId: 'P' }));
      await setImmediate();
      assert.equal(posts.filter((p) => p.action === 'record').length, 1);
      if (changeProject) {
        assert.ok($('workspace').hidden);
        assert.equal($('notice').textContent, '');
        assert.equal($('history').textContent, '');
      } else {
        assert.equal($('history').querySelectorAll('details').length, 1);
        assert.equal($('history').querySelector('textarea').value, '確認本文');
        assert.equal($('notice').textContent, '指示を記録しました。');
        window.dispatchEvent(new window.Event('focus'));
        await setImmediate();
        assert.equal(reads, 2);
      }
    },
  );
}

test('ナビ未確認の間は操作できない', async (t) => {
  const { $, copies } = await setup(t, 'loading');
  assert.ok($('workspace').hidden);
  $('copy').click();
  assert.deepEqual(copies, []);
});

for (const mode of ['未選択', '別プロジェクト', '通信失敗']) {
  test('コピー直前に再照合し、旧指示を破棄する ' + mode, async (t) => {
    const { window, $, copies } = await prepared(t);
    let resync = 0;
    window.document.addEventListener('ach:project-resync', () => resync++);
    window.fetch = async (path, options) => {
      assert.equal(path, '/api/projects');
      assert.equal(options.cache, 'no-store');
      if (mode === '通信失敗') throw new Error('network');
      return Response.json({ activeProjectId: mode === '未選択' ? null : 'B' });
    };
    $('copy').click();
    await setImmediate();
    assert.equal($('preview').value, '');
    assert.ok($('copy').disabled);
    assert.deepEqual(copies, []);
    assert.equal(resync, mode === '通信失敗' ? 0 : 1);
  });
}

test('コピー照合中にナビが切り替わると古い成功応答で復活しない', async (t) => {
  const { window, $, copies, nav } = await prepared(t);
  const request = Promise.withResolvers();
  window.fetch = () => request.promise;
  $('copy').click();
  assert.ok($('copy').disabled);
  assert.equal($('preview').value, '');
  nav.projectState = 'switching';
  nav.activeProjectId = '';
  window.document.dispatchEvent(new window.Event('ach:project-state'));
  request.resolve(Response.json({ activeProjectId: 'P' }));
  await setImmediate();
  assert.ok($('copy').disabled);
  assert.equal($('preview').value, '');
  assert.deepEqual(copies, []);
});

test('復帰照合中は操作不可、遅い旧照合は反映せず同じ指示だけ記録できる', async (t) => {
  const { window, $, copies } = await prepared(t);
  $('copy').click();
  await setImmediate();
  const request = Promise.withResolvers();
  const fetch = window.fetch;
  window.fetch = () => request.promise;
  window.dispatchEvent(new window.Event('focus'));
  assert.ok($('copy').disabled);
  assert.equal($('preview').value, '');
  $('copy').click();
  window.fetch = fetch;
  window.dispatchEvent(new window.Event('focus'));
  await setImmediate();
  request.resolve(Response.json({ activeProjectId: 'B' }));
  await setImmediate();
  assert.ok(!$('record').disabled);
  assert.deepEqual(copies, ['確認本文']);
});
test('遅いプレビュー応答は復帰後の画面に表示しない', async (t) => {
  const { window, $, copies } = await prepared(t);
  const response = Promise.withResolvers();
  const fetch = window.fetch;
  window.fetch = (path, options) => (options.body ? response.promise : fetch(path, options));
  $('compose').requestSubmit();
  await setImmediate();
  window.dispatchEvent(new window.Event('focus'));
  await setImmediate();
  response.resolve(Response.json({ previewId: 'old', instruction: '古い指示' }));
  await setImmediate();
  assert.equal($('preview').value, '');
  assert.ok($('copy').disabled);
  assert.deepEqual(copies, []);
});

test('コピー直前の照合中に入力が変われば同一プロジェクトでもコピーしない', async (t) => {
  const { window, $, copies } = await prepared(t);
  const response = Promise.withResolvers();
  window.fetch = () => response.promise;
  $('copy').click();
  $('request').dispatchEvent(new window.Event('input', { bubbles: true }));
  response.resolve(Response.json({ activeProjectId: 'P' }));
  await setImmediate();
  assert.deepEqual(copies, []);
  assert.ok($('copy').disabled);
  assert.equal($('preview').value, '');
});

test('同じ対象でも再生成した指示が異なる場合、再記録を許可しない', async (t) => {
  const { window, $, copies } = await prepared(t);
  $('copy').click();
  await setImmediate();
  const fetch = window.fetch;
  window.fetch = (path, options) =>
    options.body
      ? Response.json({ previewId: 'changed', instruction: '新しい本文' })
      : fetch(path, options);
  window.dispatchEvent(new window.Event('focus'));
  await setImmediate();
  assert.match($('notice').textContent, /内容が変わりました/);
  assert.ok($('record').disabled);
  assert.equal($('preview').value, '');
  assert.deepEqual(copies, ['確認本文']);
});

for (const state of ['switching', 'error']) {
  test('再生成中の' + state + 'で照合用IDも破棄する', async (t) => {
    const { window, $, copies, nav } = await prepared(t);
    $('copy').click();
    await setImmediate();
    const request = Promise.withResolvers();
    const fetch = window.fetch;
    window.fetch = (path, options) => (options.body ? request.promise : fetch(path, options));
    window.dispatchEvent(new window.Event('focus'));
    await setImmediate();
    const publish = (state, id) => {
      nav.projectState = state;
      nav.activeProjectId = id;
      window.document.dispatchEvent(new window.Event('ach:project-state'));
    };
    publish(state, '');
    window.fetch = fetch;
    publish('ready', 'P');
    request.resolve(Response.json({ previewId: 'preview-id', instruction: '確認本文' }));
    await setImmediate();
    assert.ok($('record').disabled);
    assert.ok($('copy').disabled);
    assert.equal($('preview').value, '');
    assert.deepEqual(copies, ['確認本文']);
  });
}

test('タスクの往復で手動解除と手動追加を維持し既定に戻せる', async (t) => {
  const { window, $ } = await setup(t, 'ready', {
    tasks: [
      { id: 'TASK-a', title: 'A', ruleSource: 'project', ruleIds: ['R'] },
      { id: 'TASK-b', title: 'B', ruleSource: 'task', ruleIds: [] },
    ],
  });
  const box = () => $('rules').querySelector('input');
  const choose = (id) => {
    $('task').value = 'TASK-' + id;
    $('task').dispatchEvent(new window.Event('change'));
  };
  assert.ok(box().checked);
  assert.match($('reason').textContent, /案件/);
  box().click();
  choose('b');
  assert.ok(!box().checked);
  assert.match($('reason').textContent, /タスク/);
  box().click();
  choose('a');
  assert.ok(!box().checked);
  assert.match($('reason').textContent, /手動/);
  $('resetRules').click();
  assert.ok(box().checked);
  choose('b');
  assert.ok(box().checked);
});

test('規約の改訂をコピー前に検知し、古いプレビューを破棄する', async (t) => {
  const { window, $, copies } = await prepared(t);
  const original = window.fetch;
  window.fetch = (path, options) =>
    options.body
      ? Response.json({ previewId: 'new', instruction: '改訂後' })
      : original(path, options);
  $('copy').click();
  await setImmediate();
  assert.deepEqual(copies, []);
  assert.equal($('preview').value, '');
  assert.ok($('record').disabled);
  assert.match($('notice').textContent, /再確認/);
});

test('タスクを往復しても遅延したプレビューは復活しない', async (t) => {
  const { window, $ } = await setup(t, 'ready', {
    tasks: ['a', 'b'].map((id) => ({ id, title: id, ruleSource: 'project', ruleIds: ['R'] })),
  });
  const original = window.fetch;
  const response = Promise.withResolvers();
  window.fetch = (path, options) => (options.body ? response.promise : original(path, options));
  $('request').value = '変更';
  $('allowed').value = 'src/';
  $('compose').requestSubmit();
  await setImmediate();
  for (const id of ['b', 'a']) {
    $('task').value = id;
    $('task').dispatchEvent(new window.Event('change'));
  }
  response.resolve(Response.json({ previewId: 'old', instruction: '旧版' }));
  await setImmediate();
  assert.equal($('preview').value, '');
  assert.ok($('copy').disabled);
});

test('復帰時は別タブの明示解除を反映し、手動選択と下書きを保ち遅延した初期値を捨てる', async (t) => {
  const task = { id: 'TASK-a', title: '作業', ruleSource: 'project', ruleIds: ['R'] };
  const { window, $, posts } = await setup(t, 'ready', { tasks: [task] });
  const original = window.fetch;
  const held = Promise.withResolvers();
  const focus = async () => {
    window.dispatchEvent(new window.Event('focus'));
    await setImmediate();
  };
  const box = () => $('rules').querySelector('input');
  $('request').value = '変更';
  $('allowed').value = 'src/';
  $('text').value = '未保存の本文';
  $('compose').requestSubmit();
  await setImmediate();
  assert.equal($('preview').value, '確認本文');
  window.fetch = (path, options) =>
    path === '/api/ai-rules' ? held.promise : original(path, options);
  await focus();
  window.fetch = original;
  const old = { ...task };
  Object.assign(task, { ruleSource: 'task', ruleIds: [] });
  await focus();
  held.resolve(
    Response.json({ projectId: 'P', tasks: [old], rules: [{ id: 'R' }], templates: [{ id: 'T' }] }),
  );
  await setImmediate();
  assert.ok(!box().checked);
  assert.match($('reason').textContent, /タスクの初期値。適用なし/);
  assert.equal($('preview').value, '');
  assert.ok($('record').disabled);
  assert.equal($('text').value, '未保存の本文');
  $('compose').requestSubmit();
  await setImmediate();
  assert.equal(posts.length, 1);
  assert.match($('feedback').textContent, /規約を選択/);
  box().click();
  await focus();
  assert.ok(box().checked);
  assert.match($('reason').textContent, /手動/);
  $('compose').requestSubmit();
  await setImmediate();
  assert.deepEqual(posts.at(-1).ruleIds, ['R']);
  box().click();
  Object.assign(task, old);
  await focus();
  assert.ok(!box().checked);
  $('resetRules').click();
  assert.ok(box().checked);
});

test('直接送信は判断できない記述を示し、確認欄を選ぶまで送信できない', async (t) => {
  const { $, posts } = await setup(t, 'ready', {
    targets: { 'TASK-a': ['a.js'] },
    confirmation: 'ok',
    endpoint: 'mock',
    payload: { model: 'mock' },
    targetPaths: ['a.js'],
    cautions: [{ place: '依頼文', line: 2, name: 'password' }],
    moreCautions: 3,
  });
  $('ai').value = 'Claude';
  $('rules').querySelector('input').click();
  $('request').value = '依頼';
  $('allowed').value = 'a.js';
  $('compose').requestSubmit();
  await setImmediate();
  assert.match($('feedback').textContent, /依頼文\s2行目/);
  $('targets').querySelector('input').click();
  $('prepare').click();
  await setImmediate();
  assert.equal($('doubts').hidden, false);
  assert.match($('doubts').textContent, /依頼文\s2行目\s「password」の近く ●●●●/);
  assert.match($('doubts').textContent, /ほかに3件あります/);
  assert.ok($('deliver').disabled);
  const box = $('doubts').querySelector('input');
  box.click();
  assert.equal($('deliver').disabled, false);
  $('deliver').click();
  await setImmediate();
  const sent = posts.filter((body) => body.action === 'send');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].acknowledged, true);
  assert.ok($('doubts').hidden);
});
