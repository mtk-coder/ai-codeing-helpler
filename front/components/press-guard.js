const controls = 'a,button,input,select,textarea,label,summary';
const pause = 600;
const reach = 24;

// 表示の変更でポインターの下の操作が入れ替わった直後は、その位置の押下を無視する。
// 二重押しの2回目や結果が出た瞬間の押下が、移動・採用・削除などの別の操作になるのを防ぐ。
// own を指定すると、area の中を押した後の変化だけを見張る。ほかの欄がある画面で、裏の更新により
// 無関係な操作を止めないために使う。
export function guardPresses(area, { own = false } = {}) {
  const doc = area.ownerDocument;
  const view = doc.defaultView;
  let point, under, swapped, pressed;
  let active = !own;
  const control = (node) => node?.closest?.(controls) ?? null;
  const far = (event, place) =>
    Math.hypot(event.clientX - place.x, event.clientY - place.y) > reach;
  function track(event) {
    point = { x: event.clientX, y: event.clientY };
    under = control(event.target);
    if (swapped && far(event, swapped)) swapped = undefined;
  }
  view.addEventListener('pointermove', track, { capture: true, passive: true });
  view.addEventListener(
    'pointerdown',
    (event) => {
      if (own) active = area.contains(event.target);
      track(event);
    },
    { capture: true, passive: true },
  );
  new view.MutationObserver(() => {
    if (!point || !active) return;
    const next = control(doc.elementFromPoint(point.x, point.y));
    if (next === under) return;
    under = next;
    const mark = { ...point, time: Infinity };
    swapped = mark;
    // 画面に出るまでは、利用者は前の表示を見て押している。描画の後から時間を数える。
    view.requestAnimationFrame(() =>
      view.requestAnimationFrame((time) => {
        mark.time = time;
      }),
    );
  }).observe(area, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ['hidden', 'open'],
  });
  view.addEventListener(
    'click',
    (event) => {
      // キーボードによる操作は位置に関係しないため止めない。
      if (!event.detail) return;
      const target = control(event.target);
      // 同じ操作を押し直しただけなら止めない。
      const same = target === pressed;
      // 処理が遅れても正しく比べられるよう、処理した時刻ではなく押した時刻を使う。
      const settled = !swapped || far(event, swapped) || event.timeStamp - swapped.time > pause;
      if (same || settled) {
        pressed = target;
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
}
