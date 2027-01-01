import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frontPage } from '../../helpers/front.mjs';
import { guardPresses } from '../../../front/components/press-guard.js';

test('表示が入れ替わった直後の別の操作だけを無視し、押し直し・離れた位置・キーボードは止めない', async (t) => {
  const { window } = frontPage(t, '<main><button>A</button><button>B</button><p></p></main>');
  const { document } = window;
  const [a, b] = document.querySelectorAll('button');
  let under = a, now = 1000;
  document.elementFromPoint = () => under;
  t.mock.method(window.performance, 'now', () => now);
  const done = [];
  for (const node of [a, b]) node.onclick = () => done.push(node.textContent);
  guardPresses(document.querySelector('main'));
  const send = (type, node, x = 10, detail = 1) =>
    node.dispatchEvent(
      new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 10, detail }),
    );
  const press = (node, x, detail) => {
    send('pointerdown', node, x);
    send('click', node, x, detail);
    return done.splice(0).join();
  };
  const swap = async (node) => {
    under = node;
    document.querySelector('p').textContent += '変';
    await new Promise((resolve) => setTimeout(resolve));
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
});
