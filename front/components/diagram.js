const svgSpace = 'http://www.w3.org/2000/svg';
const tags = new Set(
  'svg g path rect circle ellipse polygon polyline line text tspan title desc defs linearGradient stop'.split(
    ' ',
  ),
);
const attributes = new Set(
  (
    'viewBox width height preserveAspectRatio class id transform x y x1 y1 x2 y2 cx cy r rx ry dx dy d points ' +
    'fill fill-opacity fill-rule clip-rule stroke stroke-width stroke-dasharray stroke-dashoffset stroke-linecap ' +
    'stroke-linejoin stroke-miterlimit stroke-opacity opacity filter color font-family font-size font-weight ' +
    'font-style text-anchor dominant-baseline text-decoration letter-spacing offset stop-color stop-opacity gradientUnits'
  ).split(' '),
);
const maxElements = 20000;
// 値は、図の中への参照と、色・計算・変形の関数だけを許す。CSS エスケープは関数名を隠せるため許さない。
const functions = new Set(
  ' var calc clamp min max rgb rgba hsl hsla color-mix translate rotate scale matrix skewx skewy'.split(' '),
);
const permitted = (value) =>
  !/[\\<>@]|javascript:/i.test(value) &&
  [...value.replace(/url\(#[\w-]+\)/g, '').matchAll(/([^\s,;:+*/()"'-][^\s,;:+*/()"']*)?\(/g)].every(
    ([, name = '']) => functions.has(name.toLowerCase()),
  );

// 描画結果も信頼しない。許可した要素と属性だけを写し、リンク・画像・スクリプト・スタイル要素は作らない。
function copy(source, doc) {
  const node = doc.createElementNS(svgSpace, source.localName);
  for (const { name, value } of source.attributes) {
    if (attributes.has(name) && permitted(value)) node.setAttribute(name, value);
    // style 属性は CSP が止める。描画用の変数と幅・重なりだけを CSSOM で設定する。
    if (name !== 'style') continue;
    const probe = doc.createElementNS(svgSpace, 'g');
    probe.style.cssText = value;
    for (const key of [...probe.style]) {
      const item = probe.style.getPropertyValue(key);
      if ((key.startsWith('--') || key === 'mix-blend-mode') && permitted(item))
        node.style.setProperty(key, item);
    }
  }
  for (const child of source.childNodes) {
    if (child.nodeType === 3) node.append(child.data);
    // リンクは外し、中の図形と文字だけを残す。
    else if (child.localName === 'a') {
      const link = copy(child, doc);
      node.append(...link.childNodes);
    } else if (tags.has(child.localName)) node.append(copy(child, doc));
  }
  return node;
}

export function safeSvg(text, doc = document) {
  const view = doc.defaultView;
  const parsed = new view.DOMParser().parseFromString(text, 'image/svg+xml');
  const root = parsed.documentElement;
  if (root.localName !== 'svg' || parsed.querySelector('parsererror'))
    throw new Error('図の描画結果を確認できません。');
  if (parsed.getElementsByTagName('*').length > maxElements)
    throw new Error('図が大きすぎます。図を分けてください。');
  return copy(root, doc);
}

const messages = {
  CONFIG: '図の中の設定（%%{init} や先頭の ---）は使えません。この指定を削除してください。',
  LIMIT: '図が大きすぎます。図を分けてください。',
  TIMEOUT: '図の描画が時間内に終わらなかったため、中止しました。図を小さくしてください。',
  UNAVAILABLE:
    'プレビューの部品を読み込めません。npm ci と npm run build を実行してから再読み込みしてください。入力と保存はできます。',
  UNSUPPORTED_DIAGRAM: '対応していない図の種類です。1行目の記法を確認してください。',
  SYNTAX: '構文エラーがあります。',
};
export function errorText({ code, line, column, detail }) {
  const place = line && code !== 'UNSUPPORTED_DIAGRAM' ? line + '行目' + (column ? '・' + column + '文字目' : '') + '　' : '';
  const extra = code === 'SYNTAX' && detail ? '（Mermaid の説明 ' + detail + '）' : '';
  return place + (messages[code] ?? '図を描画できません。') + extra;
}

// 同じ欄の待ち行列は最新だけを残す。時間切れのときは Worker を終了し、次の図は新しい Worker で描く。
export function createRenderer(spawn = () => new Worker('/uml-worker.js'), wait = 10000) {
  const queue = new Map();
  let worker, active, timer, serial = 0;
  function finish(result, stop) {
    clearTimeout(timer);
    const { resolve } = active;
    active = undefined;
    if (stop) {
      worker?.terminate();
      worker = undefined;
    }
    resolve(result);
    next();
  }
  function start() {
    worker = spawn();
    worker.onmessage = ({ data }) => {
      if (active && data.id === active.id) finish(data);
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      if (active) finish({ error: { code: 'UNAVAILABLE' } }, true);
    };
  }
  function next() {
    if (active || !queue.size) return;
    const [key, job] = queue.entries().next().value;
    queue.delete(key);
    active = job;
    timer = setTimeout(() => finish({ error: { code: 'TIMEOUT' } }, true), wait);
    try {
      if (!worker) start();
      worker.postMessage({ id: job.id, text: job.text });
    } catch {
      finish({ error: { code: 'UNAVAILABLE' } }, true);
    }
  }
  return (key, text) =>
    new Promise((resolve) => {
      queue.get(key)?.resolve({ stale: true });
      queue.set(key, { id: ++serial, text, resolve });
      next();
    });
}

// 図は影の木に置き、色や ID が画面のほかの部分と混ざらないようにする。
export function createPreview(name, render) {
  const box = document.createElement('div');
  box.className = 'diagram';
  const status = document.createElement('p');
  status.className = 'diagram-status';
  status.setAttribute('role', 'status');
  const frame = document.createElement('div');
  frame.className = 'diagram-frame';
  frame.tabIndex = 0;
  frame.setAttribute('role', 'group');
  frame.hidden = true;
  const picture = document.createElement('div');
  picture.setAttribute('role', 'img');
  const shadow = picture.attachShadow({ mode: 'open' });
  const words = document.createElement('details');
  words.className = 'fold';
  words.hidden = true;
  const summary = document.createElement('summary');
  summary.textContent = '図の中の文字を読む';
  const list = document.createElement('ul');
  words.append(summary, list);
  frame.append(picture);
  box.append(status, frame, words);
  let ticket = 0;
  function clear(text, failed = false) {
    shadow.replaceChildren();
    list.replaceChildren();
    frame.hidden = words.hidden = true;
    status.textContent = text;
    status.classList.toggle('failed', failed);
  }
  async function show(text, { types, title = '' } = {}) {
    const current = ++ticket;
    if (!text.trim()) {
      clear('図の本文が空です。');
      return { empty: true };
    }
    status.textContent = '図を描画しています…';
    status.classList.remove('failed');
    const result = await render(box, text);
    if (current !== ticket || result.stale) return { stale: true };
    if (result.error) {
      clear(errorText(result.error), true);
      return result;
    }
    let svg;
    try {
      svg = safeSvg(result.svg);
    } catch (error) {
      clear(error.message, true);
      return { error: { code: 'OUTPUT' } };
    }
    // 大きい図は枠の中で動かす。縮めすぎて文字が読めなくなるのを防ぐ。
    svg.style.width = '100%';
    svg.style.maxWidth = result.width + 'px';
    svg.style.minWidth = Math.round(result.width * 0.75) + 'px';
    svg.style.height = 'auto';
    svg.style.display = 'block';
    svg.setAttribute('aria-hidden', 'true');
    shadow.replaceChildren(svg);
    const found = [...svg.querySelectorAll('text')].map((node) =>
      [...(node.querySelector('tspan') ? node.children : [node])].map((n) => n.textContent).join(' ').trim(),
    );
    const labels = [...new Set(found)].filter(Boolean);
    list.replaceChildren(
      ...labels.slice(0, 200).map((label) => {
        const item = document.createElement('li');
        item.textContent = label;
        return item;
      }),
    );
    const description =
      name + (title.trim() ? '「' + title.trim() + '」' : '') + 'のプレビュー。図の中の文字は' + labels.length + '件。';
    picture.setAttribute(
      'aria-label',
      description + labels.slice(0, 12).join('、') + (labels.length > 12 ? ' ほか' : ''),
    );
    frame.setAttribute('aria-label', name + 'の表示枠（矢印キーで動かせます）');
    frame.hidden = false;
    words.hidden = !labels.length;
    const dropped = result.warnings.some((code) =>
      ['URL_REFUSED', 'CALLBACK_IGNORED'].includes(code),
    );
    status.textContent =
      'プレビューを表示しています。' +
      (types && !types.includes(result.diagramType)
        ? ' ' + name + 'で使う記法と種類が違います。1行目を確認してください。'
        : '') +
      (dropped ? ' リンク・クリック操作・外部画像は表示しません。' : '');
    return result;
  }
  return {
    box,
    show,
    clear(text) {
      ++ticket;
      clear(text);
    },
  };
}
