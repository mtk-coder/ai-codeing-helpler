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
test('遅いプレビュー応答は復帰後の画面に表示せず、作り直した指示だけを示す', async (t) => {
  const { window, $, copies } = await prepared(t);
  const response = Promise.withResolvers();
  const fetch = window.fetch;
  window.fetch = (path, options) => (options.body ? response.promise : fetch(path, options));
  $('compose').requestSubmit();
  await setImmediate();
  window.fetch = fetch;
  window.dispatchEvent(new window.Event('focus'));
  await setImmediate();
  response.resolve(Response.json({ previewId: 'old', instruction: '古い指示' }));
  await setImmediate();
  assert.equal($('preview').value, '確認本文');
  assert.match($('feedback').textContent, /指示を作成しました/);
  assert.equal($('copy').disabled, false);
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
  assert.match($('withdrawal').textContent, /内容が変わりました.*貼り付けないで/);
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
  assert.match($('withdrawal').textContent, /内容が変わりました.*コピーしていません.*もう一度作成/);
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

// 実際のナビと同じ順に、離れる、確認中、確定を届ける。
function away({ window }) {
  window.dispatchEvent(new window.Event('blur'));
}
async function back({ window, nav }, id = 'P') {
  const publish = (state, id) => {
    nav.projectState = state;
    nav.activeProjectId = id;
    window.document.dispatchEvent(new window.Event('ach:project-state'));
  };
  publish('loading', '');
  window.dispatchEvent(new window.Event('focus'));
  publish('ready', id);
  await setImmediate();
}
// 最初の1件だけ応答を止める。以後の要求は通常どおり応答する。
function holdFirst(window, match) {
  const fetch = window.fetch;
  const gate = Promise.withResolvers();
  let held = false;
  window.fetch = (path, options) => {
    const body = options.body && JSON.parse(options.body);
    if (held || !match(path, body)) return fetch(path, options);
    held = true;
    return gate.promise.then(() => fetch(path, options));
  };
  return async () => {
    gate.resolve();
    await setImmediate();
  };
}
const previewing = (path, body) => body?.action === 'preview';
const withdrawal = ($) => ($('withdrawn').hidden ? '' : $('withdrawal').textContent);

const askAgain =
  /^まだコピーしていません.*残っている内容を貼り付けず.*「全文をコピー」をもう一度押して.*指示と入力は残して/;
for (const order of ['古い応答が先', '復帰の照合が先'])
  test('コピーの確認中に画面へ戻ったら、自動でコピーせず、もう一度押すよう示す　' + order, async (t) => {
    const ui = await prepared(t);
    const { window, $, copies } = ui;
    const release = holdFirst(window, previewing);
    $('copy').focus();
    $('copy').click();
    await setImmediate();
    away(ui);
    if (order === '古い応答が先') await release();
    // 離れている間に、別の画面で内容をコピーする。
    copies.push('別の内容');
    await back(ui);
    await release();
    assert.deepEqual(copies, ['別の内容']);
    assert.match(withdrawal($), askAgain);
    assert.equal(window.document.activeElement.id, 'withdrawn');
    assert.equal($('notice').textContent, '');
    assert.equal($('preview').value, '確認本文');
    assert.equal($('request').value, '確認する');
    assert.equal($('copy').disabled, false);
    // 続けて離れて戻っても、コピーせず案内を残す。
    away(ui);
    await back(ui);
    assert.match(withdrawal($), askAgain);
    assert.deepEqual(copies, ['別の内容']);
    $('copy').click();
    await setImmediate();
    assert.deepEqual(copies, ['別の内容', '確認本文']);
    assert.equal($('notice').textContent, '全文をコピーしました。');
    assert.equal(withdrawal($), '');
  });

test('もう一度押す前に入力や規約が変わったら、古い案内を残さず作り直しを示す', async (t) => {
  for (const mode of ['入力', '規約']) {
    const ui = await prepared(t);
    const { window, $, copies } = ui;
    const release = holdFirst(window, previewing);
    $('copy').click();
    await setImmediate();
    away(ui);
    await back(ui);
    await release();
    if (mode === '入力') $('request').dispatchEvent(new window.Event('input', { bubbles: true }));
    else {
      const fetch = window.fetch;
      window.fetch = (path, options) =>
        options.body
          ? Response.json({ previewId: 'changed', instruction: '新しい本文' })
          : fetch(path, options);
      away(ui);
      await back(ui);
    }
    assert.match(withdrawal($), /コピーしていません.*「指示を確認」を押して、もう一度作成/);
    assert.doesNotMatch(withdrawal($), /「全文をコピー」/);
    assert.ok($('copy').disabled);
    assert.deepEqual(copies, []);
  }
});

test('案内を閉じると、次に押すボタンへ移る', async (t) => {
  const ui = await prepared(t);
  const { window, $ } = ui;
  const release = holdFirst(window, previewing);
  $('copy').click();
  await setImmediate();
  away(ui);
  await back(ui);
  await release();
  $('dismiss').click();
  assert.equal(window.document.activeElement.id, 'copy');
  assert.equal(withdrawal($), '');
});

for (const order of ['古い応答が先', '復帰の照合が先'])
  test('コピーの確認中に指示の内容が変わったら、コピーしていないことを示す　' + order, async (t) => {
    const ui = await prepared(t);
    const { window, $, copies } = ui;
    const fetch = window.fetch;
    const release = holdFirst(window, previewing);
    $('copy').focus();
    $('copy').click();
    await setImmediate();
    away(ui);
    if (order === '古い応答が先') await release();
    const gated = window.fetch;
    let changed = true;
    window.fetch = (path, options) =>
      changed && options.body
        ? Response.json({ previewId: 'changed', instruction: '新しい本文' })
        : gated(path, options);
    await back(ui);
    changed = false;
    await release();
    window.fetch = fetch;
    assert.deepEqual(copies, []);
    assert.match(
      withdrawal($),
      /内容が変わりました.*コピーしていません.*以前の内容を貼り付けない.*もう一度作成/,
    );
    assert.equal(window.document.activeElement.id, 'withdrawn');
    assert.equal($('preview').value, '');
    assert.ok($('copy').disabled);
    assert.equal($('request').value, '確認する');
    // 続けて離れて戻っても、案内は消えない。
    away(ui);
    await back(ui);
    assert.match(withdrawal($), /コピーしていません/);
    $('dismiss').click();
    assert.equal(withdrawal($), '');
  });

for (const rejected of [true, false])
  test('書き込みの途中で離れたコピーは、復帰後に繰り返さず状態を示す ' + (rejected ? '拒否' : '応答なし'), async (t) => {
    const ui = await prepared(t);
    const { window, $ } = ui;
    const first = Promise.withResolvers();
    let calls = 0;
    window.navigator.clipboard.writeText = () => (calls++, first.promise);
    $('copy').click();
    await setImmediate();
    away(ui);
    if (rejected) first.reject(new Error('画面が前面にない'));
    await back(ui);
    assert.equal(calls, 1);
    assert.match(withdrawal($), rejected ? askAgain : /^コピーできたか確認できません.*もう一度押して/);
    assert.doesNotMatch($('notice').textContent, /全文を選択しました/);
    assert.equal($('preview').value, '確認本文');
    assert.equal($('copy').disabled, false);
  });

test('書き込みを終えたコピーは復帰後に繰り返さず、内容が変わっていれば使わないよう示す', async (t) => {
  for (const changed of [false, true]) {
    const ui = await prepared(t);
    const { window, $ } = ui;
    const done = Promise.withResolvers();
    let calls = 0;
    window.navigator.clipboard.writeText = () => (calls++, done.promise);
    $('copy').click();
    await setImmediate();
    away(ui);
    done.resolve();
    await setImmediate();
    const fetch = window.fetch;
    if (changed)
      window.fetch = (path, options) =>
        options.body
          ? Response.json({ previewId: 'changed', instruction: '新しい本文' })
          : fetch(path, options);
    await back(ui);
    assert.equal(calls, 1);
    if (changed) {
      assert.match(withdrawal($), /コピー済みの指示は貼り付けないでください/);
      assert.doesNotMatch(withdrawal($), /コピーしていません/);
    } else assert.equal($('notice').textContent, '全文をコピーしました。');
  }
});

test('何も処理していないときに戻っても指示・選択・入力位置を保ち、自動でコピーしない', async (t) => {
  const ui = await prepared(t);
  const { window, $, copies } = ui;
  $('request').focus();
  $('request').setSelectionRange(1, 3);
  away(ui);
  assert.equal($('preview').value, '');
  await back(ui);
  assert.equal($('preview').value, '確認本文');
  assert.equal($('copy').disabled, false);
  assert.equal($('record').disabled, false);
  assert.match($('feedback').textContent, /指示を作成しました/);
  assert.deepEqual(copies, []);
  assert.equal(window.document.activeElement, $('request'));
  assert.deepEqual([$('request').selectionStart, $('request').selectionEnd], [1, 3]);
});

test('自動の再確認で指示を取り下げても、理由を示して入力中の位置を奪わない', async (t) => {
  const task = { id: 'TASK-a', title: '作業', ruleSource: 'project', ruleIds: ['R'] };
  const ui = await setup(t, 'ready', { tasks: [task] });
  const { window, $, posts } = ui;
  $('request').value = '確認する';
  $('allowed').value = 'src/';
  $('compose').requestSubmit();
  await setImmediate();
  $('request').focus();
  away(ui);
  Object.assign(task, { ruleSource: 'task', ruleIds: [] });
  await back(ui);
  assert.match(withdrawal($), /規約の初期値が変わりました.*取り下げました.*もう一度作成/);
  assert.doesNotMatch(withdrawal($), /コピー/);
  assert.equal(window.document.activeElement, $('request'));
  assert.equal($('request').value, '確認する');
  assert.equal($('preview').value, '');
  assert.equal(posts.length, 1);
});

test('コピーの確認中に案件を確認できなくなったら、復旧後もコピーせず理由を示す', async (t) => {
  const ui = await prepared(t);
  const { window, $, copies, nav } = ui;
  const release = holdFirst(window, previewing);
  $('copy').click();
  await setImmediate();
  nav.projectState = 'error';
  nav.activeProjectId = '';
  window.document.dispatchEvent(new window.Event('ach:project-state'));
  assert.match($('state').textContent, /確認できません.*コピーしていません/);
  await back(ui);
  await release();
  assert.deepEqual(copies, []);
  assert.match(withdrawal($), /確認できない状態.*コピーしていません/);
  assert.equal($('preview').value, '');
});

test('コピーの確認中に別の案件へ変わったら、コピーせず内容も案内も残さない', async (t) => {
  const ui = await prepared(t);
  const { window, $, copies } = ui;
  const release = holdFirst(window, previewing);
  $('copy').click();
  await setImmediate();
  away(ui);
  await back(ui, 'B');
  await release();
  assert.deepEqual(copies, []);
  assert.ok($('workspace').hidden);
  assert.equal(withdrawal($), '');
  assert.equal($('preview').value, '');
  assert.match($('state').textContent, /作業対象が変わりました.*コピーしていません/);
});

async function choosing(t) {
  const shared = {
    targets: { 'TASK-a': ['a.js', 'b.js'] },
    confirmation: 'ok',
    endpoint: 'mock',
    payload: { model: 'mock' },
    targetPaths: ['a.js'],
    cautions: [{ place: '依頼文', line: 2, name: 'password' }],
  };
  const ui = await setup(t, 'ready', shared);
  const { $ } = ui;
  $('ai').value = 'Claude';
  $('rules').querySelector('input').click();
  $('request').value = '依頼';
  $('allowed').value = 'a.js\nb.js';
  $('compose').requestSubmit();
  await setImmediate();
  $('targets').querySelector('input').click();
  return { ...ui, shared };
}
const providing = (path, body) => body?.action === 'providerPreview';

for (const order of ['古い応答が先', '復帰の照合が先'])
  test('送信内容の確認中に画面へ戻っても確認を続ける　' + order, async (t) => {
    const ui = await choosing(t);
    const { window, $, posts } = ui;
    const release = holdFirst(window, providing);
    $('prepare').click();
    await setImmediate();
    away(ui);
    if (order === '古い応答が先') await release();
    await back(ui);
    await release();
    assert.equal($('outgoing').hidden, false);
    assert.match($('payload').value, /mock/);
    assert.equal($('delivery').textContent, '');
    assert.equal(window.document.activeElement.id, 'payload');
    assert.ok($('deliver').disabled, '機密の確認を省かない');
    assert.equal($('doubts').querySelectorAll('input').length, 1);
    $('doubts').querySelector('input').click();
    // 読んでいる途中で離れて戻っても、同じ内容なら同意と選択を保つ。
    away(ui);
    await back(ui);
    assert.equal($('outgoing').hidden, false);
    assert.ok($('doubts').querySelector('input').checked);
    assert.equal($('deliver').disabled, false);
    assert.ok($('targets').querySelector('input').checked);
    assert.ok(posts.every((body) => body.action !== 'send'));
  });

for (const mode of ['送信内容', '候補'])
  test('離れている間に' + mode + 'が変わったら、送信していないことを示し同意を取り消す', async (t) => {
    const ui = await choosing(t);
    const { $, shared, posts } = ui;
    $('prepare').click();
    await setImmediate();
    $('doubts').querySelector('input').click();
    away(ui);
    if (mode === '候補') shared.targets['TASK-a'] = ['b.js'];
    else shared.confirmation = 'changed';
    // setup は最初の値を写すため、応答の生成元を差し替える。
    const fetch = ui.window.fetch;
    ui.window.fetch = async (path, options) => {
      const response = await fetch(path, options);
      const data = response.json();
      return { ok: true, json: () => ({ ...data, ...shared }) };
    };
    await back(ui);
    assert.match(withdrawal($), new RegExp(mode + 'が変わりました|する内容が変わりました'));
    assert.match(withdrawal($), /送信していません.*送信内容を確認/);
    assert.ok($('outgoing').hidden);
    assert.ok($('deliver').disabled);
    assert.equal($('preview').value, '確認本文');
    assert.ok(posts.every((body) => body.action !== 'send'));
  });

test('コピーの確認中に入力を変えたら、コピーしていないことを示す', async (t) => {
  const { window, $, copies } = await prepared(t);
  const release = holdFirst(window, previewing);
  $('copy').click();
  await setImmediate();
  $('request').focus();
  for (let i = 0; i < 2; i++)
    $('request').dispatchEvent(new window.Event('input', { bubbles: true }));
  await release();
  assert.deepEqual(copies, []);
  assert.match(withdrawal($), /入力や選択を変えたため.*コピーしていません/);
  assert.equal(window.document.activeElement, $('request'));
});

for (const action of ['preview', 'providerPreview'])
  test('離れる前の要求が遅れて失敗しても、復帰後に続けた内容を消さない　' + action, async (t) => {
    const ui = await choosing(t);
    const { window, $ } = ui;
    const fetch = window.fetch;
    const late = Promise.withResolvers();
    window.fetch = (path, options) =>
      options.body && JSON.parse(options.body).action === action
        ? late.promise
        : fetch(path, options);
    if (action === 'preview') $('compose').requestSubmit();
    else $('prepare').click();
    await setImmediate();
    window.fetch = fetch;
    away(ui);
    await back(ui);
    late.reject(new Error('切断'));
    await setImmediate();
    assert.equal($('preview').value, '確認本文');
    assert.equal($('outgoing').hidden, action === 'preview');
    assert.equal($('copy').disabled, false);
    assert.doesNotMatch($('feedback').textContent + $('delivery').textContent, /通信に失敗/);
  });
