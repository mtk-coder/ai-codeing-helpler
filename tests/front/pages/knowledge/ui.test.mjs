import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
const html = readFileSync(
  new URL('../../../../front/pages/knowledge/knowledge.html', import.meta.url),
  'utf8',
);
function navigation(doc, id = 'P', state = 'ready') {
  const nav = doc.getElementById('app-nav');
  nav.dataset.projectState = state;
  nav.dataset.activeProjectId = id;
  nav.dispatchEvent(new doc.defaultView.Event('ach:project-state', { bubbles: true }));
}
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
    if (options?.method !== 'POST')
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
  navigation(doc);
  await start(doc, request);
  const record = doc.querySelector('#record');
  record.elements.title.value = '<img>';
  record.elements.sourceId.value = 'R';
  record.elements.cause.value = '原因';
  record.elements.solution.value = '対策';
  await submit(record);
  assert.equal(doc.querySelector('#results section h2').textContent, '<img>');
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
  navigation(reloaded);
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

async function mount(t, request, initialize = (doc) => navigation(doc)) {
  globalThis.location = { hash: '#token' };
  t.after(() => delete globalThis.location);
  const { start } = await import('../../../../front/pages/knowledge/ui.js');
  const doc = new JSDOM(html, { url: 'http://localhost/knowledge#token' }).window.document;
  initialize(doc);
  await start(doc, request);
  return doc;
}

test('未選択なら登録を閉じてプロジェクト管理へ案内する', async (t) => {
  const calls = [];
  const doc = await mount(
    t,
    async (path) => {
      calls.push(path);
      return { activeProjectId: null, projects: [] };
    },
    (doc) => navigation(doc, ''),
  );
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
    if (options?.method === 'POST') writes.push(path);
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
test('ナビがQで本文取得時にPへ切替済みなら入力を開かず同期を一度だけ要求する', async (t) => {
  const calls = [];
  let sync = 0;
  const doc = await mount(
    t,
    async (path, options) => {
      calls.push([path, options?.cache]);
      if (path === '/api/projects') return projects();
      return { projectId: 'P', entries: [], checklists: [] };
    },
    (doc) => {
      navigation(doc, 'Q');
      doc.addEventListener('ach:project-resync', () => {
        sync++;
        navigation(doc, 'Q');
      });
    },
  );
  await submit(doc.querySelector('#record'));
  assert.equal(doc.querySelector('#workspace').hidden, true);
  assert.equal(sync, 1);
  assert.deepEqual(calls, [['/api/projects', 'no-store']]);
});

test('ナビが本文より遅い場合はreadyまで待ち、失敗時は入力と結果を捨てる', async (t) => {
  const calls = [];
  const doc = await mount(
    t,
    async (path) => {
      calls.push(path);
      return path === '/api/projects'
        ? projects()
        : { projectId: 'P', entries: [], checklists: [] };
    },
    (doc) => navigation(doc, '', 'loading'),
  );
  assert.equal(doc.querySelector('#workspace').hidden, true);
  await submit(doc.querySelector('#record'));
  assert.deepEqual(calls, []);
  navigation(doc);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(doc.querySelector('#workspace').hidden, false);
  const record = doc.querySelector('#record');
  record.elements.title.value = '旧入力';
  navigation(doc, '', 'error');
  assert.equal(record.elements.title.value, '');
  assert.equal(doc.querySelector('#workspace').hidden, true);
  assert.equal(doc.querySelector('#retry').hidden, false);
});

test('保存前の照合中にswitchingになれば旧応答を破棄し、事例も観点も送信しない', async (t) => {
  for (const kind of ['record', 'item']) {
    const writes = [];
    const pending = Promise.withResolvers();
    let delay = false;
    const doc = await mount(t, async (path, options) => {
      if (options?.method === 'POST') writes.push(path);
      if (path === '/api/projects') return delay ? pending.promise : projects();
      return {
        projectId: 'P',
        entries: [{ id: 'K', title: '旧事例', category: 'bug', proposal: '確認', specIds: [] }],
        checklists: [{ id: 'L', title: '表', purpose: 'test', items: [] }],
      };
    });
    const dialog = doc.querySelector('dialog');
    dialog.showModal = () => (dialog.open = true);
    dialog.close = () => (dialog.open = false);
    const proposal = doc.querySelector('section form');
    proposal.elements.checklistId.value = 'L';
    if (kind === 'item') await submit(proposal);
    delay = true;
    const sending =
      kind === 'record'
        ? submit(doc.querySelector('#record'))
        : dialog.querySelector('.primary').onclick();
    navigation(doc, '', 'switching');
    navigation(doc, 'Q');
    pending.resolve(projects());
    await sending;
    assert.deepEqual(writes, []);
    assert.equal(doc.querySelector('#workspace').hidden, true);
    assert.equal(doc.querySelector('#results').textContent, '');
    assert.equal(dialog.open, false);
  }
});

test('復帰時の照合中は送信できず、通信障害で入力を破棄して同期の再帰を避ける', async (t) => {
  let checking = false;
  const pending = Promise.withResolvers();
  const writes = [];
  let sync = 0;
  const doc = await mount(t, async (path, options) => {
    if (options?.method === 'POST') writes.push(path);
    if (path === '/api/projects') return checking ? pending.promise : projects();
    return { projectId: 'P', entries: [], checklists: [] };
  });
  doc.addEventListener('ach:project-resync', () => sync++);
  const form = doc.getElementById('record');
  form.elements.title.value = '確認前の入力';
  checking = true;
  navigation(doc, '', 'loading');
  navigation(doc);
  assert.equal(doc.getElementById('workspace').inert, true);
  await submit(form);
  pending.reject(new Error('失敗'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(form.elements.title.value, '');
  assert.equal(doc.getElementById('workspace').hidden, true);
  assert.equal(sync, 0);
  assert.deepEqual(writes, []);
});

test('登録応答を待つ間に別タブが切り替わっても送信先を変更せず旧結果を反映しない', async (t) => {
  const data = projects();
  const writes = [];
  const doc = await mount(t, async (path, options) => {
    if (path === '/api/projects') return data;
    if (options?.method === 'POST') {
      writes.push(JSON.parse(options.body).projectId);
      data.activeProjectId = 'Q';
    }
    return { projectId: 'P', entries: [], checklists: [] };
  });
  const form = doc.getElementById('record');
  form.elements.title.value = 'Pの入力';
  await submit(form);
  await submit(form);
  assert.deepEqual(writes, ['P']);
  assert.equal(doc.getElementById('workspace').hidden, true);
  assert.equal(form.elements.title.value, '');
  assert.doesNotMatch(doc.getElementById('status').textContent, /登録しました/);
});
test('復帰で再照合中は凍結し、同一対象なら下書きを維持、切替失敗の復旧後は空欄から再開する', async (t) => {
  const doc = await mount(t, async (path) =>
    path === '/api/projects' ? projects() : { projectId: 'P', entries: [], checklists: [] },
  );
  const workspace = doc.getElementById('workspace');
  const input = doc.getElementById('record').elements.title;
  input.value = '下書き';
  navigation(doc, '', 'loading');
  assert.equal(workspace.inert, true);
  navigation(doc);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(workspace.inert, false);
  assert.equal(input.value, '下書き');
  navigation(doc, '', 'switching');
  navigation(doc, '', 'error');
  navigation(doc, '', 'loading');
  navigation(doc);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(input.value, '');
  assert.equal(workspace.hidden, false);
  assert.equal(workspace.inert, false);
});

async function registrationFixture(t) {
  const entries = [];
  const posts = [];
  const fault = {};
  const doc = await mount(t, async (path, options) => {
    if (path === '/api/projects') return projects();
    if (path === '/api/knowledge') {
      const input = JSON.parse(options.body);
      posts.push(input);
      if (fault.before) throw new TypeError('未送信');
      const saved = { ...input, id: 'K-' + posts.length, specIds: [], proposal: '案' };
      entries.unshift(saved);
      if (fault.lost) throw new TypeError('応答喪失');
      if (fault.hold) await fault.hold.promise;
      return saved;
    }
    if (path.startsWith('/api/knowledge?')) {
      if (fault.offline) throw new Error('取得失敗');
      return { projectId: 'P', entries };
    }
    return { projectId: 'P', checklists: [] };
  });
  const form = doc.getElementById('record');
  function fill() {
    form.elements.category.value = 'bug';
    form.elements.category.onchange();
    form.elements.title.value = '同じ現象';
    form.elements.cause.value = '原因';
    form.elements.solution.value = '対策';
  }
  fill();
  async function retry() {
    assert.equal(form.querySelector('button').disabled, true);
    form.querySelector('button').click();
    form.requestSubmit();
    await submit(form);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(posts.length, 1);
    assert.equal(entries.length, 1);
  }
  return { doc, form, entries, posts, fault, fill, retry };
}

test('登録成功の応答だけを失ったら全件を再取得し、明示確認後の新規登録まで再送を禁止する', async (t) => {
  const { doc, form, entries, posts, fault, fill, retry } = await registrationFixture(t);
  fault.lost = true;
  doc.getElementById('search').elements.q.value = '別件';
  await submit(form);
  assert.match(doc.getElementById('outcome').textContent, /K-1/);
  assert.equal(doc.getElementById('search').elements.q.value, '');
  await retry();
  navigation(doc, '', 'loading');
  navigation(doc);
  await new Promise((resolve) => setImmediate(resolve));
  await retry();
  const confirm = doc.getElementById('acknowledge');
  assert.equal(confirm.hidden, false);
  confirm.click();
  assert.equal(posts.length, 1);
  assert.equal(form.elements.title.value, '');
  fault.lost = false;
  fill();
  await submit(form);
  assert.equal(posts.length, 2);
  assert.equal(entries.length, 2);
});

test('保存済みで応答を保留中、同一対象に復帰しても登録を二重送信しない', async (t) => {
  const { doc, form, entries, posts, fault, retry } = await registrationFixture(t);
  fault.hold = Promise.withResolvers();
  const sending = submit(form);
  await new Promise((resolve) => setImmediate(resolve));
  navigation(doc, '', 'loading');
  navigation(doc);
  await retry();
  assert.equal(form.elements.title.value, '同じ現象');
  fault.hold.resolve();
  await sending;
  assert.equal(posts.length, 1);
  assert.equal(entries.length, 1);
  assert.equal(form.elements.title.value, '');
  assert.equal(form.querySelector('button').disabled, false);
  assert.match(doc.getElementById('status').textContent, /登録しました/);
});

test('結果不明で再取得に失敗し続けても登録はロックし、復旧後の明示確認で解除する', async (t) => {
  const { doc, form, fault, retry } = await registrationFixture(t);
  fault.lost = fault.offline = true;
  await submit(form);
  const recover = doc.getElementById('recover'),
    confirm = doc.getElementById('acknowledge');
  assert.equal(recover.hidden, false);
  assert.equal(confirm.hidden, true);
  confirm.click();
  await retry();
  await recover.onclick();
  assert.equal(confirm.hidden, true);
  await retry();
  fault.offline = false;
  await recover.onclick();
  assert.equal(confirm.hidden, false);
  await retry();
  confirm.click();
  assert.equal(form.querySelector('button').disabled, false);
});

test('送信前に通信が途絶えた場合は一致なしの確認後に下書きから登録できる', async (t) => {
  const { doc, form, entries, posts, fault } = await registrationFixture(t);
  fault.before = true;
  await submit(form);
  assert.match(doc.getElementById('outcome').textContent, /見つかりません/);
  await submit(form);
  assert.equal(posts.length, 1);
  assert.equal(entries.length, 0);
  doc.getElementById('acknowledge').click();
  assert.equal(form.elements.title.value, '同じ現象');
  fault.before = false;
  await submit(form);
  assert.equal(posts.length, 2);
  assert.equal(entries.length, 1);
});

const settled = () => new Promise((resolve) => setImmediate(resolve));
// 画面を離れる前の要求を止め、戻った後の要求と届く順番を入れ替える。
async function interruptible(t) {
  const posts = [];
  const gates = {};
  const answer = {
    item: { created: true, item: { id: 'I-1', text: '確認', sourceKnowledgeId: 'K' } },
  };
  const pass = async (name) => {
    const gate = gates[name];
    delete gates[name];
    await gate?.promise;
  };
  const entries = [{ id: 'K', title: '事例', category: 'bug', proposal: '確認', specIds: [] }];
  const doc = await mount(t, async (path, options) => {
    if (path === '/api/projects') {
      await pass('projects');
      if (answer.offline) throw new TypeError('切断');
      return { ...projects(), activeProjectId: answer.project ?? 'P' };
    }
    if (options?.method === 'POST') {
      posts.push(path);
      await pass('post');
      if (answer.error) throw answer.error;
      return path === '/api/inspection' ? answer.item : {};
    }
    return {
      projectId: 'P',
      entries,
      checklists: [{ id: 'L', title: '表', purpose: 'test', items: [] }],
    };
  });
  const dialog = doc.querySelector('dialog');
  dialog.showModal = () => (dialog.open = true);
  dialog.close = () => (dialog.open = false);
  const form = doc.getElementById('record');
  form.elements.category.value = 'bug';
  form.elements.category.onchange();
  for (const name of ['title', 'cause', 'solution']) form.elements[name].value = '入力 ' + name;
  const proposal = doc.querySelector('section form');
  proposal.elements.text.value = '編集した観点';
  proposal.elements.checklistId.value = 'L';
  return {
    doc,
    posts,
    answer,
    form,
    proposal,
    hold: (name) => {
      const gate = Promise.withResolvers();
      gates[name] = gate;
      return async () => {
        gate.resolve();
        await settled();
      };
    },
    back: async (id = 'P') => {
      navigation(doc, '', 'loading');
      navigation(doc, id);
      await settled();
    },
    register: () => submit(form),
    add: async () => {
      await submit(proposal);
      return dialog.querySelector('.primary').onclick();
    },
  };
}
const operations = {
  登録: {
    start: (ui) => ui.register(),
    message: (ui) => ui.form.querySelector('[role=alert]'),
    unsaved: /^登録していません.*入力は残しています.*もう一度「登録する」/,
    kept: (ui) => ui.form.elements.title.value === '入力 title',
  },
  観点の追加: {
    start: (ui) => ui.add(),
    message: (ui) => ui.proposal.querySelector('p'),
    unsaved: /^観点表に追加していません.*入力は残しています.*もう一度「追加内容を確認」/,
    kept: (ui) => ui.proposal.isConnected && ui.proposal.elements.text.value === '編集した観点',
  },
};

for (const [name, operation] of Object.entries(operations))
  for (const order of ['古い応答が先', '復帰の照合が先'])
    test(
      name + 'の保存前に画面へ戻ったら、保存していないことと次の操作を示す　' + order,
      async (t) => {
        const ui = await interruptible(t);
        const { doc, posts } = ui;
        const release = ui.hold('projects');
        const sending = operation.start(ui);
        await settled();
        navigation(doc, '', 'loading');
        if (order === '古い応答が先') await release();
        await ui.back();
        await release();
        await sending;
        assert.deepEqual(posts, []);
        assert.match(operation.message(ui).textContent, operation.unsaved);
        assert.equal(doc.activeElement, operation.message(ui));
        assert.ok(operation.kept(ui));
        assert.equal(doc.getElementById('workspace').inert, false);
        await operation.start(ui);
        assert.equal(posts.length, 1);
      },
    );

for (const order of ['保存の応答が先', '復帰の照合が先'])
  test(
    '観点の追加を送信した後に画面へ戻ったら、追加済みであることを1回の送信で示す　' + order,
    async (t) => {
      const ui = await interruptible(t);
      const { doc, posts, proposal } = ui;
      const release = ui.hold('post');
      const sending = ui.add();
      await settled();
      assert.equal(posts.length, 1);
      navigation(doc, '', 'loading');
      if (order === '保存の応答が先') await release();
      await ui.back();
      if (order === '復帰の照合が先') {
        assert.equal(doc.getElementById('workspace').inert, true);
        await ui.add();
        await ui.register();
      }
      await release();
      await sending;
      assert.equal(posts.length, 1);
      const message = proposal.querySelector('p');
      assert.match(message.textContent, /^追加しました。I-1/);
      assert.equal(doc.activeElement, message);
      assert.match(doc.querySelector('.added').textContent, /I-1/);
      assert.equal(proposal.elements.text.value, '編集した観点');
      assert.equal(doc.getElementById('workspace').inert, false);
    },
  );

test('送信した後に画面へ戻って拒否されたら、理由と保存していないことを示す', async (t) => {
  const ui = await interruptible(t);
  const release = ui.hold('post');
  ui.answer.error = Object.assign(new Error('出典を選び直してください。'), { status: 409 });
  const sending = ui.register();
  await settled();
  await ui.back();
  await release();
  await sending;
  const alert = ui.form.querySelector('[role=alert]');
  assert.match(alert.textContent, /登録していません.*出典を選び直して/);
  assert.equal(ui.form.elements.title.value, '入力 title');
  assert.equal(ui.posts.length, 1);
});

test('登録した後に画面へ戻っても、登録したことを示し続ける', async (t) => {
  const ui = await interruptible(t);
  await ui.register();
  const status = ui.doc.getElementById('status');
  assert.equal(status.textContent, '登録しました。');
  assert.equal(ui.doc.activeElement, status);
  await ui.back();
  assert.equal(status.textContent, '登録しました。');
});

test('追加を保存した後に案件を確認できなければ、追加済みであることを示して停止する', async (t) => {
  const ui = await interruptible(t);
  const release = ui.hold('post');
  const sending = ui.add();
  await settled();
  ui.answer.offline = true;
  await release();
  await sending;
  assert.match(ui.doc.getElementById('status').textContent, /確認できません.*追加済みです/);
  assert.ok(ui.doc.getElementById('workspace').hidden);
});

for (const [name, operation] of Object.entries(operations))
  test(name + 'の途中で別の案件へ変わったら、保存せず案内も内容も残さない', async (t) => {
    const ui = await interruptible(t);
    const { doc, posts } = ui;
    const release = ui.hold('projects');
    const sending = operation.start(ui);
    await settled();
    ui.answer.project = 'Q';
    await ui.back('Q');
    await release();
    await sending;
    assert.deepEqual(posts, []);
    assert.ok(doc.getElementById('workspace').hidden);
    assert.equal(
      doc.getElementById('status').textContent,
      'プロジェクトが切り替わりました。再読み込みしてください。',
    );
    assert.equal(ui.form.elements.title.value, '');
    assert.equal(doc.getElementById('results').textContent, '');
  });

test('検索欄に入力中の復帰は、入力と位置を変えない', async (t) => {
  const ui = await interruptible(t);
  const field = ui.doc.getElementById('search').elements.q;
  field.value = '入力中';
  field.focus();
  await ui.back();
  assert.equal(ui.doc.activeElement, field);
  assert.equal(field.value, '入力中');
  assert.equal(ui.proposal.isConnected, true);
});

async function failNavigation(doc) {
  navigation(doc, '', 'error');
  await settled();
}
for (const order of ['保存の応答が先', '確認の失敗が先'])
  test(
    '登録を送信した後に案件を確認できなくなったら、状態と確かめ方を示し入力を残す　' + order,
    async (t) => {
      const ui = await interruptible(t);
      const { doc, form, posts } = ui;
      const get = (id) => doc.getElementById(id);
      let synced = 0;
      doc.addEventListener('ach:project-resync', () => synced++);
      const release = ui.hold('post');
      const sending = ui.register();
      await settled();
      assert.equal(posts.length, 1);
      navigation(doc, '', 'loading');
      if (order === '保存の応答が先') await release();
      await failNavigation(doc);
      if (order === '確認の失敗が先') {
        assert.match(
          get('outcome').textContent,
          /登録できたかどうか、まだ分かりません.*もう一度登録せず.*一覧で確認/,
        );
        assert.match(get('outcome').textContent, /入力は残しています/);
        assert.equal(form.elements.title.value, '入力 title');
        assert.equal(get('workspace').hidden, false);
        assert.equal(get('workspace').inert, true);
        assert.equal(get('retry').hidden, true);
        await ui.register();
        await release();
      }
      await sending;
      assert.match(get('outcome').textContent, /^事例は登録済みです.*もう一度登録せず/);
      assert.equal(doc.activeElement, get('outcome'));
      assert.equal(get('recovery').hidden, false);
      assert.equal(get('recovery').inert, false);
      assert.equal(get('results').textContent, '');
      await get('recover').onclick();
      assert.equal(synced, 1);
      await ui.back();
      assert.equal(get('status').textContent, '登録しました。');
      assert.equal(get('recovery').hidden, true);
      assert.equal(posts.length, 1);
      assert.equal(doc.querySelectorAll('#results section').length, 1);
    },
  );

test('登録の結果が不明なまま案件を確認できなくなっても、復旧後に一覧で確かめるまで再送しない', async (t) => {
  const ui = await interruptible(t);
  const { doc, form, posts } = ui;
  const release = ui.hold('post');
  const sending = ui.register();
  await settled();
  ui.answer.error = new TypeError('応答喪失');
  await failNavigation(doc);
  await release();
  await sending;
  assert.match(doc.getElementById('outcome').textContent, /まだ分かりません/);
  await ui.back();
  assert.match(doc.getElementById('outcome').textContent, /見つかりません/);
  await ui.register();
  assert.equal(posts.length, 1);
  doc.getElementById('acknowledge').click();
  assert.equal(form.elements.title.value, '入力 title');
  assert.equal(form.querySelector('button').disabled, false);
});

for (const order of ['拒否が先', '復旧が先'])
  test(
    '案件を確認できない間をはさんで登録を拒否されたら、理由を示し入力と一覧を戻す　' + order,
    async (t) => {
      const ui = await interruptible(t);
      const { doc, form } = ui;
      const release = ui.hold('post');
      const sending = ui.register();
      await settled();
      ui.answer.error = Object.assign(new Error('出典を選び直してください。'), { status: 409 });
      await failNavigation(doc);
      if (order === '拒否が先') {
        await release();
        assert.match(
          doc.getElementById('outcome').textContent,
          /^登録していません.*出典を選び直して/,
        );
      }
      await ui.back();
      await release();
      await sending;
      await settled();
      assert.match(
        form.querySelector('[role=alert]').textContent,
        /^登録していません.*出典を選び直して/,
      );
      assert.equal(form.elements.title.value, '入力 title');
      assert.equal(doc.getElementById('recovery').hidden, true);
      assert.equal(doc.getElementById('workspace').inert, false);
      assert.equal(doc.querySelectorAll('#results section').length, 1);
    },
  );

test('登録の送信後に別の案件へ切り替わったら、入力も案内も残さない', async (t) => {
  const ui = await interruptible(t);
  const { doc, form } = ui;
  const release = ui.hold('post');
  const sending = ui.register();
  await settled();
  navigation(doc, '', 'switching');
  assert.equal(doc.getElementById('workspace').hidden, true);
  assert.equal(doc.getElementById('recovery').hidden, true);
  ui.answer.project = 'Q';
  await ui.back('Q');
  await release();
  await sending;
  assert.equal(form.elements.title.value, '');
  assert.equal(doc.getElementById('outcome').textContent, '');
  assert.match(doc.getElementById('status').textContent, /切り替わりました/);
});
