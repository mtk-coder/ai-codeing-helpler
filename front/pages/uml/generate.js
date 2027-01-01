import { api } from '/static/api/client.js';
import { el } from '/static/utils/dom.js';
import { createPreview } from '/static/components/diagram.js';
import { createFold } from '/static/shared/fold.js';

const post = (body) =>
  api('/api/uml/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
const providers = ['Codex', 'Claude'];

function button(text, run, className) {
  const node = el('button', text, className);
  node.type = 'button';
  node.onclick = run;
  return node;
}
function link(text, href) {
  const node = el('a', text);
  node.href = href + location.hash;
  return node;
}
function listOf(items) {
  const list = el('ul');
  list.append(...items.map((item) => el('li', item)));
  return list;
}

// 生成は種類ごとに独立させる。途中で別のタブを開いても、結果はこの種類の欄だけに出す。
export function mountGenerate(kind, { render, refresh, draft, adopt, changed }) {
  const box = el('section', undefined, 'uml-generate');
  const title = el('h3', '自動生成');
  title.id = 'uml-generate-' + kind.key;
  box.setAttribute('aria-labelledby', title.id);
  const off = el('p', undefined, 'uml-off');
  off.hidden = true;
  off.append(
    'generate_uml がオフのため、自動生成は使えません。',
    link('設定 → Tool設定', '/settings?view=tools'),
    ' で有効にできます。手動での登録はそのまま使えます。',
  );
  const fields = el('div');
  const requestLabel = el('label', '作ってほしい内容（任意）');
  const request = el('textarea');
  request.rows = 2;
  requestLabel.append(request);
  const materials = createFold('uml-materials', '材料にする資料', {
    heading: 'span',
    initial: false,
  });
  const choices = el('div');
  materials.element.append(choices);
  const providerLabel = el('label', '使う AI');
  const provider = el('select');
  provider.append(...providers.map((name) => new Option(name, name)));
  providerLabel.append(provider);
  const connection = el('p', undefined, 'uml-connection');
  const start = button('自動生成', prepare, 'primary');
  const message = el('p');
  message.setAttribute('role', 'status');
  const output = el('div', undefined, 'uml-output');
  output.tabIndex = -1;
  output.setAttribute('role', 'group');
  output.setAttribute('aria-label', kind.name + 'の自動生成の確認');
  output.hidden = true;
  fields.append(requestLabel, materials.element, providerLabel, connection, start);
  box.append(
    title,
    el('p', kind.name + 'を AI が作ります。入力欄が空でも使えます。結果は確認してから採用します。'),
    off,
    fields,
    message,
    output,
  );

  const excluded = new Set();
  let info, connected, touched, state = '', busy = false;
  function setState(next, text = '') {
    state = next;
    message.textContent = text;
    changed();
  }
  provider.oninput = (event) => event.stopPropagation();
  provider.onchange = () => {
    touched = true;
    showConnection();
  };
  function showConnection() {
    const ready = connected?.[provider.value];
    connection.replaceChildren();
    if (ready) connection.append(provider.value + ' に接続済みです。');
    else
      connection.append(
        connected ? provider.value + ' は未接続です。' : '接続状態を確認できません。',
        link('AI接続設定', '/ai-settings?view=' + provider.value.toLowerCase()),
        ' で接続してください。',
      );
    start.disabled = busy || !ready || !info?.enabled;
  }
  function update(nextInfo, nextConnected) {
    info = nextInfo;
    connected = nextConnected;
    off.hidden = info.enabled;
    fields.hidden = !info.enabled;
    if (!touched) provider.value = providers.find((name) => connected?.[name]) ?? providers[0];
    const allowed = info.sources.filter((row) => row.allowed);
    choices.replaceChildren(
      ...allowed.map((row) => {
        const label = el('label');
        const check = el('input');
        check.type = 'checkbox';
        check.checked = !excluded.has(row.id);
        check.onchange = () => {
          if (check.checked) excluded.delete(row.id);
          else excluded.add(row.id);
          showCount();
        };
        label.append(check, ' ' + row.kind + '　' + row.title);
        return label;
      }),
    );
    function showCount() {
      const used = allowed.filter((row) => !excluded.has(row.id)).length;
      materials.count.textContent = used + ' / ' + allowed.length + '件を選択';
    }
    showCount();
    const blocked = info.sources.filter((row) => !row.allowed);
    // 閉じたままでも、送られない資料があると分かるようにする。
    materials.note.textContent = blocked.length
      ? 'Tool がオフで使えない資料 ' + blocked.length + '件'
      : '';
    for (const tool of new Set(blocked.map((row) => row.tool))) {
      const row = el('p');
      const kinds = info.sources.find((item) => item.tool === tool).kind;
      row.append(
        tool + ' がオフのため、' + kinds + 'は材料にしません。',
        link('設定 → Tool設定', '/settings?view=tools'),
      );
      choices.append(row);
    }
    if (!info.sources.length)
      choices.append(el('p', '仕様書・設計書は登録されていません。作ってほしい内容を入力してください。'));
    showConnection();
  }
  function working(next) {
    busy = next;
    showConnection();
  }
  function close() {
    output.replaceChildren();
    output.hidden = true;
  }
  function open(...nodes) {
    output.replaceChildren(...nodes);
    output.hidden = false;
  }
  function failed(error) {
    setState(
      '',
      error.status ? error.message : '接続を確認できません。送信済みの場合があります。自動で再送はしません。',
    );
  }

  async function prepare() {
    if (busy) return;
    if (state === 'review' && !confirm('確認待ちの結果を破棄して、作り直しますか？')) return;
    working(true);
    close();
    setState('preparing', '送信内容を準備しています…');
    try {
      await refresh();
      if (!info.enabled) return setState('');
      const body = {
        projectId: info.projectId,
        version: info.version,
        provider: provider.value,
        kind: kind.key,
        request: request.value,
        ...draft(),
        sourceIds: info.sources
          .filter((row) => row.allowed && !excluded.has(row.id))
          .map((row) => row.id),
      };
      confirmSending(body, await post({ ...body, action: 'preview' }));
    } catch (error) {
      failed(error);
    } finally {
      working(false);
    }
  }

  function confirmSending(body, prepared) {
    const { endpoint, payload, cautions, moreCautions } = prepared;
    const nodes = [
      el('h4', '送信前の確認'),
      el('p', '送信先　' + endpoint + ' ／ ' + payload.model),
      el('p', '以下の内容を外部に送信します。機密情報を含まないことを確認してください。'),
      ...(cautions?.length
        ? [el('p', 'この画面では値の一部を「●●●●」と伏せています。送信するのは、伏せる前の元の値です。')]
        : []),
    ];
    const pre = el('pre', JSON.stringify(payload, null, 2));
    pre.tabIndex = 0;
    nodes.push(pre);
    const send = button('承認して送信', () => deliver(body, prepared, consent?.checked), 'primary');
    let consent;
    if (cautions?.length) {
      nodes.push(
        el('p', 'パスワードやキーの値かどうかを判断できない記述があります。'),
        listOf([
          ...cautions.map(({ place, line, name }) => place + '　' + line + '行目　「' + name + '」の近く'),
          ...(moreCautions ? ['ほかに' + moreCautions + '件あります。'] : []),
        ]),
      );
      consent = el('input');
      consent.type = 'checkbox';
      const label = el('label');
      label.append(consent, ' 機密情報ではないことを確認しました');
      nodes.push(label);
      send.disabled = true;
      consent.onchange = () => {
        send.disabled = !consent.checked;
      };
    }
    const actions = el('div', undefined, 'actions');
    actions.append(
      send,
      button('取り消す', () => {
        close();
        setState('', '取り消しました。送信していません。');
        start.focus();
      }),
    );
    nodes.push(actions);
    open(...nodes);
    setState('confirm', '送信内容を確認してください。まだ送信していません。');
    if (output.getClientRects?.().length) output.focus();
  }

  async function deliver(body, { confirmation }, acknowledged) {
    if (busy) return;
    working(true);
    // 確認欄を閉じるとページが縮み、二重押しの2回目が別のリンクに当たる。結果が出るまで残す。
    if (output.getClientRects?.().length) output.focus({ preventScroll: true });
    for (const control of output.querySelectorAll('button, input')) control.disabled = true;
    setState('sending', 'AI が図を作成しています…　別のタブへ移っても続きます。');
    try {
      await review(
        await post({
          ...body,
          action: 'send',
          approved: true,
          confirmation,
          ...(acknowledged ? { acknowledged } : {}),
        }),
      );
    } catch (error) {
      close();
      failed(error);
    } finally {
      working(false);
    }
  }

  async function review({ status, mermaid, missing }) {
    const notes = missing.length ? [el('p', '足りない情報・確認してほしい点'), listOf(missing)] : [];
    const dismiss = button(status === 'ok' ? '採用しない' : '閉じる', () => {
      close();
      setState('', status === 'ok' ? '採用しませんでした。入力欄は変えていません。' : '');
      start.focus();
    });
    const actions = el('div', undefined, 'actions');
    if (status !== 'ok') {
      actions.append(dismiss);
      open(el('h4', '図を作りませんでした'), el('p', '材料が足りません。内容を補ってからやり直してください。'), ...notes, actions);
      setState('notice', '材料が足りないため、図を作りませんでした。');
      return;
    }
    const preview = createPreview(kind.name, render);
    const pre = el('pre', mermaid);
    pre.tabIndex = 0;
    const source = el('details', undefined, 'fold');
    source.open = true;
    source.append(el('summary', '作成された Mermaid'), pre);
    const use = (replace) => () => {
      if (!adopt(mermaid, replace)) return;
      close();
      setState('', '入力欄に入れました。まだ保存していません。');
    };
    const accept = button('採用して入力欄に入れる', use(false), 'primary');
    actions.append(accept);
    if (draft().content.trim())
      actions.append(button('表示中の入力と置き換える', use(true)));
    actions.append(dismiss);
    // 描画を待ってから一度に表示し、表示後に操作の位置が動かないようにする。
    const { error } = await preview.show(mermaid, { types: kind.types });
    if (error) accept.textContent = 'エラーのまま入力欄に入れて直す';
    open(
      el('h4', '作成結果の確認'),
      el('p', 'まだ保存も採用もしていません。入力欄に内容があるときは、新しい図の入力欄に入れます。'),
      preview.box,
      source,
      ...notes,
      actions,
    );
    setState(
      'review',
      error
        ? '作成された図は表示できません。構文や大きさを確認してください。'
        : '図ができました。内容を確認してください。',
    );
  }
  return { box, update, state: () => state };
}
