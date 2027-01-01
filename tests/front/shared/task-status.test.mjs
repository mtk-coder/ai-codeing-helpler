import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { progress } from '../../../app/services/tasks/plan.mjs';
import {
  completionRate,
  nextTab,
  stateOf,
  statusBadge,
  tabOf,
  taskStates,
  taskTabBar,
} from '../../../front/shared/task-status.js';

const css = readFileSync(new URL('../../../front/styles/nav.css', import.meta.url), 'utf8');
const color = (name) => {
  const value = new RegExp('--' + name + ': (#[0-9a-f]{6});').exec(css)?.[1];
  assert.ok(value, name);
  return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255);
};
const luminance = (rgb) =>
  rgb
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};
const hue = ([r, g, b]) => {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};

test('状態の色は文字を読め、背景と明暗のどちらでも札の中で完結する', () => {
  for (const state of ['pending', 'in-progress', 'awaiting', 'done']) {
    const background = color('task-' + state + '-bg');
    assert.ok(contrast(color('task-' + state), background) >= 4.5, state);
    // 枠と左端の線は、画面の背景に対して見分けられる。
    for (const page of ['#0e1925', '#182432', '#1b2a39']) {
      const rgb = [1, 3, 5].map((i) => parseInt(page.slice(i, i + 2), 16) / 255);
      assert.ok(contrast(color('task-' + state + '-line'), rgb) >= 3, state + page);
    }
  }
});

test('作業中・承認待ち・完了の色は互いに、また警告・エラー・強調の色と離れている', () => {
  const states = ['in-progress', 'awaiting', 'done'].map((s) => hue(color('task-' + s + '-line')));
  const others = ['#ffcf78', '#ffb69e', '#ffb3c1', '#a3f1da'].map((value) =>
    hue([1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255)),
  );
  const gap = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
  states.forEach((value, i) => {
    for (const other of [...states.slice(i + 1), ...others]) assert.ok(gap(value, other) >= 40);
  });
});

test('完了率は全件完了だけを100%、完了なしだけを0%とし、保存側の計算と一致する', () => {
  for (const total of [0, 1, 2, 3, 8, 101, 200, 1000])
    for (let done = 0; done <= total; done++) {
      const rate = completionRate(done, total);
      const rows = Array.from({ length: total }, (_, i) => ({
        id: String(i),
        status: i < done ? 'done' : 'pending',
        dependsOn: [],
      }));
      assert.equal(rate === 100, total > 0 && done === total, done + '/' + total);
      assert.equal(rate === 0, done === 0, done + '/' + total);
      assert.ok(Number.isInteger(rate));
      if (total <= 200 || done < 12 || done > 988) assert.equal(progress(rows).percent, rate);
    }
  assert.equal(completionRate(3, 8), 37);
});

test('中断中と未確認も作業中側に置き、どのタブにも出ないタスクを作らない', () => {
  assert.equal(stateOf({ status: 'in_progress', checkpoint: {} }), 'paused');
  assert.equal(stateOf({}), 'unknown');
  for (const state of Object.keys(taskStates))
    assert.equal(tabOf(state), state === 'done' ? 'done' : 'active');
});

test('タブは矢印・Home・End で移り、選択と件数を読み上げに渡す', (t) => {
  const dom = new JSDOM('<div id="bar"></div><div id="panel"></div>');
  globalThis.document = dom.window.document;
  t.after(() => {
    delete globalThis.document;
  });
  assert.equal(nextTab('Enter', 'active'), undefined);
  const [bar, panel] = ['bar', 'panel'].map((id) => dom.window.document.getElementById(id));
  const moves = [];
  const tabs = taskTabBar(bar, panel, (key) => {
    moves.push(key);
    tabs.update(key, { active: 3, done: 0 });
  });
  tabs.update('active', { active: 3, done: 0 });
  const press = (key) =>
    dom.window.document.activeElement.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key, bubbles: true }),
    );
  tabs.buttons.get('active').focus();
  for (const key of ['ArrowRight', 'ArrowRight', 'End', 'Home', 'ArrowLeft']) press(key);
  assert.deepEqual(moves, ['done', 'active', 'done', 'active', 'done']);
  const selected = bar.querySelector('[aria-selected=true]');
  assert.equal(dom.window.document.activeElement, selected);
  assert.equal(selected.textContent, '完了 0件');
  assert.equal(bar.querySelectorAll('[tabindex="0"]').length, 1);
  assert.equal(panel.getAttribute('aria-labelledby'), selected.id);
  const badge = statusBadge('done', '<img>');
  assert.equal(badge.querySelector('img'), null);
  assert.equal(badge.querySelector('svg').getAttribute('aria-hidden'), 'true');
});
