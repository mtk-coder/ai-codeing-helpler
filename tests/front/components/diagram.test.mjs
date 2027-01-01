import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frontPage } from '../../helpers/front.mjs';
import { createPreview, createRenderer, errorText, safeSvg } from '../../../front/components/diagram.js';

test('描画結果の許可外の要素・属性・外部参照・スタイルを写さない', (t) => {
  const { document } = frontPage(t, '<main></main>').window;
  const svg = safeSvg(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9" onload="x()" style="--_l:red;--_x:url(https://x.invalid);position:fixed">' +
      '<style>*{display:none}</style><script>x()</script><image href="https://x.invalid/a.png"/>' +
      '<foreignObject><p>x</p></foreignObject><animate attributeName="x"/>' +
      '<a href="javascript:x()"><text onclick="x()" fill="red">残す</text></a>' +
      '<rect fill="url(https://x.invalid)" filter="var(--_d)" width="3"/></svg>',
    document,
  );
  assert.equal(svg.querySelectorAll('style,script,image,foreignObject,animate,a').length, 0);
  assert.doesNotMatch(svg.outerHTML, /x\.invalid|onclick|onload|javascript|position/);
  assert.equal(svg.style.getPropertyValue('--_l'), 'red');
  assert.equal(svg.querySelector('text').textContent, '残す');
  assert.equal(svg.querySelector('rect').getAttribute('filter'), 'var(--_d)');
  assert.throws(() => safeSvg('<p>x</p>', document));
  assert.throws(
    () => safeSvg('<svg xmlns="http://www.w3.org/2000/svg">' + '<g/>'.repeat(20001) + '</svg>', document),
    /大きすぎます/,
  );
});

function workers() {
  const list = [];
  const spawn = () => {
    const worker = { sent: [], postMessage: (data) => worker.sent.push(data), terminate: () => (worker.ended = true) };
    list.push(worker);
    return worker;
  };
  return { list, spawn };
}

test('終わらない描画はWorkerを終了し、次の図は新しいWorkerで描く', async () => {
  const { list, spawn } = workers();
  const render = createRenderer(spawn, 20);
  const slow = render('a', '1');
  const next = render('b', '2');
  assert.deepEqual(await slow, { error: { code: 'TIMEOUT' } });
  assert.equal(list[0].ended, true);
  const { id } = list[1].sent[0];
  list[1].onmessage({ data: { id: id - 1, svg: '古い応答' } });
  list[1].onmessage({ data: { id, svg: '新しい応答' } });
  assert.equal((await next).svg, '新しい応答');
});

test('同じ欄の待ちは最新だけを描き、部品がないときは理由を返す', async () => {
  const { list, spawn } = workers();
  const render = createRenderer(spawn);
  const first = render('a', '1');
  const old = render('b', '2');
  const latest = render('b', '3');
  assert.deepEqual(await old, { stale: true });
  list[0].onmessage({ data: { id: list[0].sent[0].id } });
  await first;
  assert.equal(list[0].sent[1].text, '3');
  list[0].onerror({});
  assert.deepEqual(await latest, { error: { code: 'UNAVAILABLE' } });
  const missing = createRenderer(() => {
    throw new Error();
  });
  assert.equal((await missing('a', '1')).error.code, 'UNAVAILABLE');
});

test('遅れた描画を新しい図に重ねず、読み上げ用の説明と文字一覧を付ける', async (t) => {
  frontPage(t, '<main></main>');
  const jobs = [];
  const preview = createPreview('クラス図', () => new Promise((resolve) => jobs.push(resolve)));
  const result = (text) => ({
    svg: '<svg xmlns="http://www.w3.org/2000/svg"><text><tspan>' + text + '</tspan></text></svg>',
    width: 10,
    diagramType: 'x',
    warnings: ['URL_REFUSED'],
  });
  const old = preview.show('旧');
  const latest = preview.show('新', { types: ['classDiagram'], title: '会員' });
  jobs[1](result('新しい図'));
  await latest;
  jobs[0](result('古い図'));
  assert.deepEqual(await old, { stale: true });
  const picture = preview.box.querySelector('[role=img]');
  assert.match(picture.getAttribute('aria-label'), /クラス図「会員」.*1件。新しい図/);
  assert.equal(preview.box.querySelector('li').textContent, '新しい図');
  assert.match(preview.box.querySelector('[role=status]').textContent, /種類が違います.*リンク/);
  const failed = preview.show('壊れた図');
  jobs[2]({ error: { code: 'SYNTAX', line: 2, column: 3 } });
  await failed;
  assert.equal(picture.shadowRoot.childNodes.length, 0);
  assert.match(preview.box.textContent, /2行目・3文字目/);
  assert.deepEqual(await preview.show('  '), { empty: true });
});

test('エラーの案内は不明な分類でも空にならない', () => {
  assert.match(errorText({ code: 'LIMIT' }), /図を分けて/);
  assert.equal(errorText({ code: 'X' }), '図を描画できません。');
});
