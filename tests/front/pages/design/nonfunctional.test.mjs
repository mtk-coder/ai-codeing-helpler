import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frontPage } from '../../../helpers/front.mjs';

const keys = [
  'availability',
  'performance',
  'operation',
  'migration',
  'security',
  'environment',
];
const states = { needed: '入力済み', undecided: '未定' };
// サーバーの応答と同じ形。判定そのものはサービスの試験で確かめる。
const response = (items = {}, revision = null) => ({
  textLimit: 1000,
  revision,
  items: keys.map((key) => ({
    key,
    name: '分類 ' + key,
    description: '決めること',
    targetExample: '目標の例',
    reasonExample: '理由の例',
    decision: '',
    target: '',
    reason: '',
    ...items[key],
    state: states[items[key]?.decision] ?? '未入力',
  })),
});
const failure = (status, message) => Object.assign(new Error(message), { status });

async function page(t, { api, verify = async () => true }) {
  const dom = frontPage(t, '<main><section id="nonfunctional"></section></main>');
  const root = dom.window.document.getElementById('nonfunctional');
  const { mountNonfunctional } = await import('../../../../front/pages/design/nonfunctional.js');
  await mountNonfunctional(root, 'P', api, verify);
  const field = (key, name) =>
    root.querySelector('#nonfunctional-' + key + (name ? '-' + name : ''));
  return {
    root,
    field,
    document: dom.window.document,
    set(input, value) {
      input.value = value;
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    },
    badge: (key) => field(key).closest('fieldset').querySelector('legend span').textContent,
    save: () => root.querySelector('form').onsubmit({ preventDefault() {} }),
    status: () => root.querySelector('[role=status]').textContent,
    problem: () => root.querySelector('[role=alert]').textContent,
  };
}

test('未入力と説明・記入例を示し、例を入力欄に入れず、判断に合う欄だけを出す', async (t) => {
  const ui = await page(t, { api: async () => response() });
  assert.equal(ui.root.querySelectorAll('fieldset').length, 6);
  assert.match(ui.root.textContent, /まだ入力していません/);
  assert.match(ui.root.textContent, /ほかの作業は進められます/);
  for (const input of ui.root.querySelectorAll('textarea, select')) {
    assert.equal(input.value, '');
    assert.ok(!input.placeholder);
    assert.equal(input.labels.length, 1);
    const note = ui.document.getElementById(input.getAttribute('aria-describedby'));
    assert.match(note.textContent, /決めること|の記入例\s(目標|理由)の例/);
  }
  const boxes = ['target', 'reason'].map((name) => ui.field('security', name));
  const shown = () => boxes.map((input) => !input.parentElement.hidden);
  const examples = () =>
    boxes.map((input) => !ui.document.getElementById(input.id + '-example').hidden);
  assert.deepEqual(examples(), [true, false], '決める前から目標値の例を示す');
  assert.deepEqual(shown(), [false, false]);
  ui.set(ui.field('security'), 'needed');
  assert.deepEqual([shown(), ui.badge('security')], [[true, false], '未保存']);
  ui.set(boxes[0], '管理者だけ');
  ui.set(ui.field('security'), 'unneeded');
  assert.deepEqual([shown(), examples()], [[false, true], [false, true]]);
  ui.set(ui.field('security'), 'needed');
  assert.equal(boxes[0].value, '管理者だけ');
  ui.set(boxes[0], '');
  ui.set(ui.field('security'), '');
  assert.equal(ui.badge('security'), '未入力');
});

test('保存した版を引き継ぎ、残りの分類と、保存中に書いた未保存の入力を示す', async (t) => {
  const posts = [];
  let pending;
  const ui = await page(t, {
    api: async (path, options) => {
      if (options.method !== 'POST') return response();
      const body = JSON.parse(options.body);
      posts.push(body);
      await pending?.promise;
      return response(body.items, 'r' + posts.length);
    },
  });
  const saved = t.mock.fn();
  ui.root.addEventListener('ach:saved', saved);
  ui.set(ui.field('availability'), 'needed');
  ui.set(ui.field('availability', 'target'), '4時間以内');
  ui.set(ui.field('migration'), 'undecided');
  await ui.save();
  assert.match(ui.status(), /^保存しました。まだ決まっていない分類\s分類 performance、/);
  assert.match(ui.status(), /migration/);
  assert.doesNotMatch(ui.status(), /availability/);
  assert.match(ui.root.textContent, /入力済み 1 \/ 6件未定 1件、未入力 4件/);
  assert.deepEqual([ui.badge('availability'), ui.badge('migration')], ['入力済み', '未定']);
  assert.equal(saved.mock.callCount(), 1);
  assert.equal(posts[0].revision, null);
  assert.equal(posts[0].projectId, 'P');
  assert.deepEqual(posts[0].items.availability, {
    decision: 'needed',
    target: '4時間以内',
    reason: '',
  });

  pending = Promise.withResolvers();
  const second = ui.save();
  await ui.save();
  ui.set(ui.field('migration'), 'unneeded');
  pending.resolve();
  await second;
  assert.equal(posts.length, 2, '保存中は二重に送らない');
  assert.equal(posts[1].revision, 'r1');
  assert.equal(ui.badge('migration'), '未保存');
  assert.match(ui.root.querySelector('summary').textContent, /未保存 1件/);
});

test('保存できないときは理由をボタンの近くに示し、入力を残す', async (t) => {
  let error = failure(409, '別の画面で非機能要件が更新されました。');
  let ready = true;
  let posts = 0;
  const ui = await page(t, {
    api: async (path, options) => {
      if (options.method !== 'POST') return response();
      posts++;
      throw error;
    },
    verify: async () => ready,
  });
  ui.set(ui.field('operation'), 'needed');
  ui.set(ui.field('operation', 'target'), '毎日1回');
  await ui.save();
  assert.match(ui.problem(), /保存していません。別の画面/);
  error = new TypeError('fetch failed');
  await ui.save();
  assert.match(ui.problem(), /保存結果を確認できません/);
  ready = false;
  await ui.save();
  assert.match(ui.problem(), /作業対象を確認できない/);
  assert.equal(posts, 2);
  assert.equal(ui.field('operation', 'target').value, '毎日1回');
  assert.equal(ui.badge('operation'), '未保存');
  assert.equal(ui.status(), '');
  const { nextElementSibling } = ui.root.querySelector('.actions');
  assert.equal(nextElementSibling.getAttribute('role'), 'status');
});

test('読み込みに失敗したら理由を示し、空の入力欄を出さない', async (t) => {
  const ui = await page(t, {
    api: async () => {
      throw failure(409, '作業中のプロジェクトが変わりました。');
    },
  });
  assert.match(ui.problem(), /読み込めませんでした。作業中/);
  assert.equal(ui.root.querySelector('form'), null);
});
