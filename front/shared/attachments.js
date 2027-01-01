import { renderMarkdown as markdown } from '/static/components/markdown.js';
import { createFold, reveal } from '/static/shared/fold.js';

export function renderMarkdown(container, text) {
  // 長文ではDOMの増加を避け、全文をプレーンテキストで表示する。
  if (text.length > 100000) {
    const pre = document.createElement('pre');
    pre.textContent = text;
    container.replaceChildren(pre);
  } else markdown(container, text);
}

function node(tag, text = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function button(label, run) {
  const b = node('button', label);
  b.type = 'button';
  b.onclick = run;
  return b;
}
function tsv(rows) {
  return rows
    .map((row) =>
      row.map((s) => (/["\t\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s)).join('\t'),
    )
    .join('\n');
}
export function mountAttachments(
  container,
  { projectId, kind, ownerId, onImport, onList, orphan = false },
) {
  const token = location.hash.slice(1);
  const query = { projectId, kind };
  if (orphan) query.orphan = '1';
  if (ownerId != null) query.ownerId = ownerId;
  const controller = new AbortController();
  const { signal } = controller;
  const file = node('input');
  file.type = 'file';
  file.accept = '.md,.xlsx';
  const label = node('label', '原本（.md / .xlsx、16 MiB まで）');
  label.append(file);
  const list = node('div'),
    view = node('div'),
    status = node('p');
  status.setAttribute('role', 'status');
  const fold = createFold('attachments-' + kind + (orphan ? '-orphan' : ''), '原本の一覧', {
    heading: 'strong',
  });
  fold.element.append(list);
  fold.note.classList.add('attention');
  const region = node('fieldset');
  region.append(
    node('legend', ownerId ? 'この項目の添付' : '案件共通の添付'),
    label,
    button('原本を添付', () =>
      run(async () => {
        const data = file.files[0];
        if (!data || !data.size || data.size > 16 * 1024 * 1024)
          throw new Error('空ではない16 MiB 以下のファイルを選んでください。');
        await request({ action: 'upload', name: data.name }, data);
        file.value = '';
        await refresh();
        fold.element.open = true;
        status.textContent = '原本を保存しました。本文にはまだ反映していません。';
      }),
    ),
    status,
    fold.element,
    view,
  );
  if (orphan) region.replaceChildren(node('legend', '削除済み対象の原本'), status, fold.element);
  container.replaceChildren(region);
  let busy = false;
  // 表示時の読み込みは利用者が頼んだ操作ではないため、失敗しても欄を開かず、見出しで示す。
  async function run(fn, asked = true) {
    if (busy || signal.aborted) return;
    busy = true;
    region.disabled = true;
    status.textContent = '処理中…';
    try {
      await fn();
      if (status.textContent === '処理中…') status.textContent = '';
    } catch (e) {
      if (!signal.aborted) status.textContent = e.message;
    } finally {
      busy = false;
      region.disabled = false;
      if (asked && status.textContent) reveal(status);
    }
  }
  async function request(params = {}, body) {
    if (!token || !projectId) throw new Error('認証と案件を確認してください。');
    const response = await fetch(
      '/api/attachments?' + new URLSearchParams({ ...query, ...params }),
      {
        method: body === undefined ? 'GET' : 'POST',
        signal,
        body,
        cache: 'no-store',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
      },
    );
    if (!response.ok) throw new Error((await response.json()).error);
    const data = params.action === 'download' ? await response.blob() : await response.json();
    signal.throwIfAborted();
    return data;
  }
  function show(item, data) {
    view.replaceChildren(node('h4', item.name));
    const content = node('div');
    let text = data.text;
    if (data.sheets) {
      const select = node('select');
      select.setAttribute('aria-label', '表示・取込シート');
      for (const sheet of data.sheets) select.append(node('option', sheet.name));
      select.onchange = () => {
        const { rows } = data.sheets[select.selectedIndex];
        text = tsv(rows);
        const table = node('table');
        for (const row of rows.slice(0, 100)) {
          const tr = node('tr');
          for (const value of row.slice(0, 30)) tr.append(node('td', value));
          table.append(tr);
        }
        content.replaceChildren(
          node(
            'p',
            '先頭100行・30列まで表示。取り込みは選択シート全体（TSV）。数式は [数式] と表示します。',
          ),
          table,
        );
      };
      view.append(select);
      select.onchange();
    } else renderMarkdown(content, text);
    view.append(content);
    if (onImport)
      view.append(
        button('下書きに取り込む', () =>
          run(async () => {
            if (!confirm('表示中の内容を下書きに反映しますか？ 保存・送信は別操作です。')) return;
            const current = await request();
            if (!current.some((i) => i.id === item.id))
              throw new Error('添付を再確認してください。');
            signal.throwIfAborted();
            await onImport({ text, attachment: item });
            status.textContent = '下書きに反映しました。内容を確認してください。';
          }),
        ),
      );
  }
  async function refresh() {
    let items;
    try {
      items = await request();
    } finally {
      if (!signal.aborted) {
        fold.note.textContent = items ? '' : '取得できません';
        onList?.(Boolean(items));
      }
    }
    view.replaceChildren();
    list.replaceChildren();
    fold.count.textContent = items.length + '件';
    if (orphan && !items.length) list.textContent = '該当する原本はありません。';
    for (const item of items) {
      const { id, name, size } = item;
      const row = node('div', name + '（' + size + ' バイト）');
      if (orphan) row.prepend(node('p', '旧対象 ID　' + item.ownerId));
      else
        row.append(
          button('プレビュー', () =>
            run(async () => show(item, await request({ action: 'preview', id }))),
          ),
        );
      row.append(
        button('原本を取得', () =>
          run(async () => {
            const blob = await request({ action: 'download', id });
            const link = node('a');
            link.href = URL.createObjectURL(blob);
            link.download = name;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 30000);
          }),
        ),
        button('削除', () =>
          run(async () => {
            if (!confirm('原本「' + name + '」を削除しますか？')) return;
            await request({ action: 'delete', id }, '');
            await refresh();
          }),
        ),
      );

      list.append(row);
    }
  }
  run(refresh, false);
  return () => {
    controller.abort();
    region.remove();
  };
}
