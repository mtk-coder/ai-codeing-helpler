import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frontPage } from '../../helpers/front.mjs';
import { guardPresses } from '../../../front/components/press-guard.js';

test('表示が入れ替わった直後の別の操作だけを無視し、押し直し・離れた位置・キーボードは止めない', async (t) => {
  const { window } = frontPage(t, '<main><button>A</button><button>B</button><p></p></main>');
  const { document } = window;
  const [a, b] = document.querySelectorAll('button');
  let under = a, now = 1000;
  const frames = [];
  window.requestAnimationFrame = (run) => frames.push(run);
  const paint = () => {
    for (let i = 0; i < 2; i++) for (const run of frames.splice(0)) run(now);
  };
  document.elementFromPoint = () => under;
  const done = [];
  for (const node of [a, b]) node.onclick = () => done.push(node.textContent);
  guardPresses(document.querySelector('main'));
  const send = (type, node, x = 10, detail = 1, at = now) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 10, detail });
    Object.defineProperty(event, 'timeStamp', { value: at });
    node.dispatchEvent(event);
  };
  const press = (node, x, detail, at) => {
    send('pointerdown', node, x);
    send('click', node, x, detail, at);
    return done.splice(0).join();
  };
  const swap = async (node, painted = true) => {
    under = node;
    document.querySelector('p').textContent += '変';
    await new Promise((resolve) => setTimeout(resolve));
    if (painted) paint();
  };
  assert.equal(press(a), 'A');
  await swap(b);
  assert.equal(press(b), '');
  assert.equal(press(a), 'A');
  assert.equal(press(b, 10, 0), 'B');
  now += 601;
  assert.equal(press(b), 'B');
  await swap(a);
  assert.equal(press(a), '');
  assert.equal(press(a, 90), 'A');
  // 描画が遅れている間と、描画の前に押したものを後から処理するときは、時間が過ぎたとみなさない。
  await swap(b, false);
  now += 5000;
  assert.equal(press(b, 90), '');
  paint();
  now += 5000;
  assert.equal(press(b, 90, 1, now - 5400), '');
  assert.equal(press(b, 90), 'B');
});

test('own を指定すると、中を押した後の変化だけを見張り、裏の更新ではほかの欄の操作を止めない', async (t) => {
  const { window } = frontPage(t, '<main><button>A</button><p></p></main><button>B</button>');
  const { document } = window;
  const [a, b] = document.querySelectorAll('button');
  let under = b;
  document.elementFromPoint = () => under;
  window.requestAnimationFrame = () => {};
  const done = [];
  for (const node of [a, b]) node.onclick = () => done.push(node.textContent);
  guardPresses(document.querySelector('main'), { own: true });
  const press = async (node, next) => {
    for (const type of ['pointerdown', 'click'])
      node.dispatchEvent(
        new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY: 10, detail: 1 }),
      );
    under = next;
    document.querySelector('p').textContent += '変';
    await new Promise((resolve) => setTimeout(resolve));
    return done.splice(0).join();
  };
  // 外を押した後に中が変わっても、次の押下を止めない。
  assert.equal(await press(b, a), 'B');
  assert.equal(await press(a, b), 'A');
  // 中を押した後に変わったときは、二重押しの2回目を止める。
  assert.equal(await press(b, b), '');
});
