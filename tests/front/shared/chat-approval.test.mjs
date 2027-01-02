import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { digest } from '../../../app/core/patch.mjs';
import { describe, partition } from '../../../app/services/review/blocks.mjs';
import { mountChatApproval } from '../../../front/shared/chat-approval.js';

test('A→B→A の切替開始時に送信中の承認と選択を破棄し、旧応答を復活させない', async () => {
  const f = fixture();
  const gate = Promise.withResolvers();
  let signal;
  f.mount({
    api: async (path, options) => {
      if (options.body) {
        signal = options.signal;
        return gate.promise;
      }
      return f.api(path, options);
    },
  });
  await f.wait(f.button);
  f.inputs()[0].click();
  f.button().click();
  await f.wait(() => signal);
  const doc = f.container.ownerDocument;
  for (const id of ['B', 'p'])
    doc.dispatchEvent(new doc.defaultView.CustomEvent('ach:project-state', { detail: id }));
  assert.ok(signal.aborted);
  assert.equal(f.container.textContent, '');
  f.mount();
  await f.wait(f.button);
  gate.resolve(f.change);
  await delay(5);
  assert.equal(f.events.length, 0);
  assert.ok(f.inputs().every((input) => !input.checked));
  assert.ok(f.button().disabled);
});

test('同じ案件の再確認では選択を残し、別案件・切替・取得失敗では破棄する', async () => {
  for (const [state, id, kept] of [
    ['loading', '', true],
    ['ready', 'p', true],
    ['ready', 'other', false],
    ['switching', '', false],
    ['error', '', false],
  ]) {
    const f = fixture();
    const doc = f.container.ownerDocument;
    const nav = doc.createElement('header');
    nav.id = 'app-nav';
    Object.assign(nav.dataset, { projectState: state, activeProjectId: id });
    doc.body.append(nav);
    f.mount();
    await f.wait(f.button);
    f.inputs()[0].click();
    doc.dispatchEvent(new doc.defaultView.CustomEvent('ach:project-state'));
    assert.equal(f.inputs().filter((input) => input.checked).length, kept ? 1 : 0, state + id);
    if (!kept) assert.equal(f.container.textContent, '');
  }
});

const ids = { projectId: 'p', taskId: 't', instructionId: 'i', resultId: 'r', analysisId: 'a' };
test('候補の関数・前後行・根拠と分岐をブロック別に安全に描画する', async () => {
  const f = fixture();
  const graph = {
    nodes: [
      { id: 's', label: '判定', changed: false },
      { id: 'a', label: '<img>', changed: true },
    ],
    edges: [
      { from: 's', to: 'a', label: '一致' },
      { from: 's', to: 's', label: '不一致' },
    ],
  };
  f.change.chatCandidate = { comparisonId: 'comparison', candidateId: 'C1' };
  for (const b of f.change.blocks)
    b.chat = {
      functionName: 'format',
      beforeFlow: graph,
      afterFlow: graph,
      impact: '表示',
      tests: ['境界確認'],
      references: ['spec', 'viewpoint', 'rule'].map((kind) => ({
        kind,
        sourceId: kind,
        location: '節',
        excerpt: '本文',
      })),
    };
  f.mount();
  await f.wait(f.button);
  const details = f.container.querySelector('fieldset details');
  details.querySelector('summary').click();
  assert.ok(details.open);
  assert.match(
    details.textContent,
    /format.*旧 1〜1 行.*新 1〜1 行.*仕様.*観点.*規約.*影響.*境界確認/,
  );
  assert.equal(details.querySelectorAll('table').length, 2);
  assert.match(details.textContent, /分岐 一致.*分岐 不一致/);
  assert.equal(details.querySelector('mark').textContent, '変更 <img>');
  assert.equal(details.querySelector('img'), null);
});
const patch =
  'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+<img>\n@@ -22 +22 @@\n-z\n+Z\n';
function fixture() {
  const container = new JSDOM('<main></main>').window.document.querySelector('main');
  const impact = { id: 'a', root: '/repo', stepId: null };
  const checklist = {
    id: 'c',
    title: '実装',
    purpose: 'implementation',
    items: [{ id: 'q', text: '範囲' }],
  };
  const blocks = describe(patch, ['安全', '統一']).map((b) => ({ ...b, itemId: 'q' }));
  const change = {
    ...ids,
    id: 'change',
    status: 'proposed',
    stepId: null,
    impact,
    checklist,
    checklistId: 'c',
    patch,
    digest: digest(patch),
    blocks,
    approvals: [],
  };
  const model = {
    projectId: 'p',
    gitRoot: '/repo',
    selectionRevision: 0,
    tasks: [{ id: 't', stepId: null, blockedBy: [] }],
    impacts: { t: impact },
    aiResults: [ids],
    checklists: [checklist],
    changes: [change],
  };
  const state = { activeProjectId: 'p', gitRoot: '/repo' },
    projects = { ...state };
  const posts = [],
    events = [];
  async function api(path, { body }) {
    if (!body)
      return structuredClone(
        { '/api/implementation': model, '/api/state': state, '/api/projects': projects }[path],
      );
    posts.push({ path, body });
    if (path.endsWith('/propose')) model.changes.push(change);
    else {
      const { pending, reasons } = partition(change.patch, change.blocks, body.blockIds);
      change.approvals.push({ appliedAt: 'now', blocks: [blocks[0]] });
      change.patch = pending;
      change.digest = digest(pending);
      change.blocks = describe(pending, reasons).map((b) => ({ ...b, itemId: 'q' }));
    }
    return structuredClone(change);
  }
  const mount = (override = {}) =>
    mountChatApproval(container, { ...ids, api, onChange: (e) => events.push(e), ...override });
  const inputs = () => [...container.querySelectorAll('input')];
  const button = () => container.querySelector('button');
  async function wait(predicate) {
    for (let i = 0; i < 200; i++) {
      if (predicate()) return;
      await delay(5);
    }
    assert.fail(container.textContent);
  }
  return {
    container,
    model,
    change,
    projects,
    state,
    posts,
    events,
    mount,
    inputs,
    button,
    wait,
    api,
  };
}

test('同一結果を取り込み、選択だけでは送らず、二重承認を防ぎ履歴と残りを復元する', async () => {
  const { container, model, change, posts, events, mount, inputs, button, wait } = fixture();
  model.changes = [];
  const dispose = mount();
  await wait(button);
  button().click();
  await wait(() => inputs().length === 2);
  assert.deepEqual(posts, [
    {
      path: '/api/implementation/propose',
      body: {
        projectId: 'p',
        taskId: 't',
        instructionId: 'i',
        resultId: 'r',
        checklistId: 'c',
        itemId: 'q',
      },
    },
  ]);
  assert.equal(container.querySelector('img'), null);
  assert.match(
    container.querySelector('fieldset').textContent,
    /安全.*変更前.*-old.*変更後.*\+<img>/,
  );
  assert.ok(inputs().every((i) => !i.checked));
  assert.ok(button().disabled);
  const id = change.blocks[0].id;
  inputs()[0].click();
  assert.match(container.textContent, /2 ブロック中 1 件/);
  assert.equal(posts.length, 1);
  const approve = button();
  approve.click();
  approve.click();
  await wait(() => inputs().length === 1);
  assert.deepEqual(posts.slice(1), [
    {
      path: '/api/implementation/apply',
      body: {
        projectId: 'p',
        taskId: 't',
        gitRoot: '/repo',
        selectionRevision: 0,
        changeId: 'change',
        digest: digest(patch),
        approved: true,
        blockIds: [id],
      },
    },
  ]);
  assert.deepEqual(events, Array(2).fill({ resultId: 'r', changeId: 'change' }));
  inputs()[0].click();
  mount();
  dispose();
  await wait(() => inputs().length === 1);
  assert.equal(inputs()[0].checked, false);
  assert.match(container.textContent, /適用済み.*安全.*統一/);
});
test('未整理のファイルで止まったら案内を文字で示し、選択を残して同じ画面から続けられる', async () => {
  const f = fixture();
  let stops = 2;
  f.mount({
    api: async (path, options) => {
      if (options.body && stops-- > 0)
        throw Object.assign(new Error('Git に未登録\n・「<img src=x>」'), { status: 409, unsettled: true });
      return f.api(path, options);
    },
  });
  await f.wait(() => f.inputs().length === 2);
  f.inputs()[0].click();
  for (const left of [1, 0]) {
    f.button().click();
    await f.wait(() => stops === left && f.container.querySelector('.unsettled'));
    assert.equal(f.container.querySelectorAll('.unsettled').length, 1);
    assert.match(f.container.querySelector('.unsettled').textContent, /<img src=x>/);
    assert.equal(f.container.querySelector('img'), null);
    assert.deepEqual(f.inputs().map((i) => i.checked), [true, false]);
  }
  assert.equal(f.posts.length, 0);
  f.button().click();
  await f.wait(() => f.inputs().length === 1);
  assert.equal(f.posts.length, 1);
  assert.equal(f.container.querySelector('.unsettled'), null);
});
test('照合基盤の欠落や理由・ブロック対応の欠落は承認不可', async () => {
  for (const mutate of [
    (f) => delete f.state.gitRoot,
    (f) => delete f.model.gitRoot,
    (f) => delete f.model.selectionRevision,
    (f) => (f.model.selectionRevision = -1),
    (f) => delete f.projects.gitRoot,
    (f) => (f.change.blocks[0].reason = ' '),
    (f) => f.change.blocks.reverse(),
    (f) => f.change.blocks.pop(),
    (f) => (f.model.aiResults = []),
    (f) => (f.change.impact.id = 'new'),
  ]) {
    const f = fixture();
    mutate(f);
    f.mount();
    await f.wait(() => f.button() || f.container.textContent.includes('変わりました'));
    assert.ok(f.inputs().every((i) => i.disabled));
    assert.equal(f.posts.length, 0);
  }
});
test('表示後に案件・対象・版・提案が変わったら送信しない', async () => {
  for (const mutate of [
    (f) => (f.projects.activeProjectId = 'other'),
    (f) => (f.state.gitRoot = '/other'),
    (f) => (f.model.selectionRevision = 2),
    (f) => (f.change.digest = 'new'),
    (f) => (f.change.status = 'superseded'),
    (f) => (f.model.impacts.t.id = 'new'),
  ]) {
    const f = fixture();
    f.mount();
    await f.wait(f.button);
    f.inputs()[1].click();
    mutate(f);
    f.button().click();
    await f.wait(() => f.button()?.textContent.includes('再取得'));
    assert.equal(f.posts.length, 0);
    assert.equal(f.inputs().length, 0);
  }
});
test('再照合中の破棄で遅延応答と古い選択を無効にする', async () => {
  const f = fixture();
  const gate = Promise.withResolvers();
  let pause = false,
    signal;
  const dispose = f.mount({
    api: async (path, options) => {
      signal = options.signal;
      if (pause) await gate.promise;
      return f.api(path, options);
    },
  });
  await f.wait(f.button);
  f.inputs()[0].click();
  pause = true;
  f.button().click();
  dispose();
  assert.ok(signal.aborted);
  gate.resolve();
  await delay(5);
  assert.equal(f.container.textContent, '');
  assert.equal(f.posts.length, 0);
});

test('許可した新規ファイルは全体を1ブロックで示し、許可の記録がなければ承認できない', async () => {
  const added =
    'diff --git a/n b/n\nnew file mode 100644\n--- /dev/null\n+++ b/n\n@@ -0,0 +1,2 @@\n+<img>\n+two\n';
  for (const allowed of [true, false]) {
    const f = fixture();
    const combined = patch + added;
    Object.assign(f.change, {
      patch: combined,
      digest: digest(combined),
      blocks: describe(combined, ['安全', '統一', '作成']).map((b) => ({ ...b, itemId: 'q' })),
      ...(allowed ? { newPaths: ['n'] } : {}),
    });
    f.mount();
    if (!allowed) {
      await f.wait(() => /確認できません/.test(f.container.textContent));
      assert.equal(f.inputs().length, 0);
      continue;
    }
    await f.wait(f.button);
    assert.equal(f.inputs().length, 3);
    assert.match(f.container.textContent, /新規ファイル n/);
    const box = [...f.container.querySelectorAll('fieldset')].at(-1);
    assert.match(box.textContent, /ファイル全体.*（なし）.*\+<img>/s);
    assert.equal(f.container.querySelector('img'), null);
  }
});

test('却下は日時と名前だけを記録し、変更案と承認の操作を残す', async () => {
  const f = fixture();
  const at = '2027-01-02T03:04:05.000Z';
  f.model.signer = '田中';
  f.change.approvals.push({ appliedAt: at, blocks: [] });
  f.model.signoffs = {
    change: { approvals: [{ at, name: null }], rejections: [{ at, name: '佐藤', digest: 'old' }] },
  };
  const posts = [];
  f.mount({
    api: async (path, options) => {
      if (!options.body) return f.api(path, options);
      posts.push({ path, body: options.body });
      f.model.signoffs.change.rejections.unshift({ at, name: '田中', digest: f.change.digest });
      return { id: 'change', resultId: 'r', signoffs: f.model.signoffs.change };
    },
  });
  const press = () => [...f.container.querySelectorAll('button')].find((b) => /却下/.test(b.textContent));
  await f.wait(press);
  const text = () => f.container.textContent;
  assert.match(text(), /却下の記録 2027.*名前 佐藤（以前の内容）.*承認・適用済み 2027.*名前なし/);
  assert.match(text(), /「田中」の名前で記録します.*本人確認はしていません/);
  // 表示名だけが変わっても、操作の対象は変わっていない。
  f.model.signer = '山田';
  f.inputs()[1].click();
  press().click();
  await f.wait(() => text().includes('却下として記録しました'));
  assert.deepEqual(posts, [
    {
      path: '/api/implementation/reject',
      body: {
        projectId: 'p', taskId: 't', changeId: 'change', digest: f.change.digest, selectionRevision: 0,
      },
    },
  ]);
  assert.match(f.container.ownerDocument.activeElement.textContent, /却下として記録しました/);
  assert.equal(press(), undefined, '同じ内容を二重に記録しない');
  assert.equal(f.inputs().length, 2);
  assert.equal(f.events.length, 0);
  assert.deepEqual(
    [...f.inputs()].map((i) => i.checked),
    [false, true],
    '選んだブロックを残す',
  );
  assert.match(text(), /2 ブロック中 1 件を選択/);
  assert.equal(f.button().disabled, false, '却下の後でも承認できる');
  f.inputs()[1].click();
  assert.equal(f.button().disabled, true);
});
