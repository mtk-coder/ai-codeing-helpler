import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frontPage } from '../../../helpers/front.mjs';
import { kinds } from '../../../../app/services/design/uml.mjs';

const info = {
  projectId: 'A',
  version: '1/0',
  enabled: true,
  sources: [{ id: 'SPEC-a', kind: '仕様書', title: '仕様', allowed: true, tool: 'search_spec' }],
};
const wait = () => new Promise((resolve) => setTimeout(resolve, 5));

async function mounted(t, answer, { content = '', rendered } = {}) {
  const dom = frontPage(t, '<main></main>');
  const { document } = dom.window;
  Object.assign(globalThis, { Option: dom.window.Option, confirm: () => true });
  t.after(() => {
    delete globalThis.Option;
    delete globalThis.confirm;
  });
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const body = JSON.parse(options.body);
    sent.push(body);
    return body.action === 'preview'
      ? Response.json({ confirmation: 'c', endpoint: 'e', payload: { model: 'm' }, ...answer.notice })
      : answer.fail
        ? Response.json({ error: '混雑' }, { status: 409 })
        : Response.json(answer.result);
  });
  const { mountGenerate } = await import('../../../../front/pages/uml/generate.js');
  const adopted = [];
  const panel = mountGenerate(kinds[1], {
    render: async () =>
      rendered ?? { svg: '<svg xmlns="http://www.w3.org/2000/svg"/>', width: 1, diagramType: 'classDiagram', warnings: [] },
    refresh: async () => {},
    draft: () => ({ title: '', content }),
    adopt: (...args) => adopted.push(args),
    changed() {},
  });
  panel.update(info, { Claude: true });
  document.querySelector('main').append(panel.box);
  const click = async (name) => {
    const node = [...panel.box.querySelectorAll('button')].find((b) => b.textContent === name);
    assert.ok(node, name);
    node.click();
    await wait();
  };
  return { panel, sent, adopted, click, find: (name) => [...panel.box.querySelectorAll('button')].some((b) => b.textContent === name) };
}

test('送信前の確認を経て、採用したときだけ入力欄に渡す', async (t) => {
  const { panel, sent, adopted, click, find } = await mounted(t, {
    result: { status: 'ok', mermaid: 'classDiagram', missing: ['不足'] },
  });
  await click('自動生成');
  assert.deepEqual(sent.map((b) => b.action), ['preview']);
  assert.deepEqual([sent[0].provider, sent[0].sourceIds], ['Claude', ['SPEC-a']]);
  assert.equal(panel.state(), 'confirm');
  assert.doesNotMatch(panel.box.textContent, /●●●●/);
  await click('承認して送信');
  assert.equal(panel.state(), 'review');
  assert.match(panel.box.textContent, /不足/);
  assert.equal(find('表示中の入力と置き換える'), false);
  assert.deepEqual(adopted, []);
  await click('採用して入力欄に入れる');
  assert.deepEqual(adopted, [['classDiagram', false]]);
  assert.equal(panel.state(), '');
});

test('構文エラーは採用前に示し、入力済みなら置換を別の操作にする', async (t) => {
  const { panel, adopted, click } = await mounted(
    t,
    { result: { status: 'ok', mermaid: '壊れた図', missing: [] } },
    { content: '既存', rendered: { error: { code: 'SYNTAX', line: 1 } } },
  );
  await click('自動生成');
  await click('承認して送信');
  assert.match(panel.box.textContent, /構文エラー/);
  assert.match(panel.box.textContent, /エラーのまま入力欄に入れて直す/);
  await click('表示中の入力と置き換える');
  assert.deepEqual(adopted, [['壊れた図', true]]);
});

test('判断できない記述は確認するまで送れず、失敗と材料不足では採用操作を出さない', async (t) => {
  const answer = { notice: { cautions: [{ place: '仕様', line: 2, name: 'トークン' }] }, fail: true };
  const { panel, sent, click, find } = await mounted(t, answer);
  await click('自動生成');
  assert.match(panel.box.textContent, /「●●●●」と伏せています。送信するのは、伏せる前の元の値/);
  await click('承認して送信');
  assert.equal(sent.length, 1);
  panel.box.querySelector('.uml-output input').click();
  await click('承認して送信');
  assert.equal(sent[1].acknowledged, true);
  assert.match(panel.box.textContent, /混雑/);
  answer.fail = false;
  answer.notice = {};
  answer.result = { status: 'insufficient', mermaid: '', missing: ['登場人物'] };
  await click('自動生成');
  await click('承認して送信');
  assert.match(panel.box.textContent, /材料が足りない.*登場人物/);
  assert.equal(panel.state(), 'notice');
  assert.equal(find('採用して入力欄に入れる'), false);
});

test('Toolのオフ・資料のオフ・未接続では理由と設定への行き方を示す', async (t) => {
  const { panel } = await mounted(t, {});
  const start = [...panel.box.querySelectorAll('button')].find((b) => b.textContent === '自動生成');
  panel.update({ ...info, sources: [{ ...info.sources[0], allowed: false }] }, {});
  assert.equal(start.disabled, true);
  assert.match(panel.box.textContent, /search_spec がオフ.*Codex は未接続/s);
  const materials = panel.box.querySelector('details.fold');
  assert.equal(materials.open, false);
  assert.equal(
    materials.querySelector('summary').textContent,
    '材料にする資料0 / 0件を選択Tool がオフで使えない資料 1件',
  );
  assert.ok(panel.box.querySelector('a[href="/ai-settings?view=codex#sample"]'));
  const off = panel.box.querySelector('.uml-off');
  assert.equal(off.hidden, true);
  panel.update({ ...info, enabled: false }, { Claude: true });
  assert.equal(off.hidden, false);
  assert.equal(start.closest('[hidden]') !== null, true);
  assert.ok(off.querySelector('a[href="/settings?view=tools#sample"]'));
});
