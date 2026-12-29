import { renderMarkdown as markdown } from '/static/components/markdown.js';

export function renderMarkdown(container, text) {
  // ?????????DOM??????????????????????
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
export function mountAttachments(container, { projectId, kind, ownerId, onImport }) {
  const token = location.hash.slice(1);
  const query = { projectId, kind };
  if (ownerId != null) query.ownerId = ownerId;
  const controller = new AbortController();
  const { signal } = controller;
  const file = node('input');
  file.type = 'file';
  file.accept = '.md,.xlsx';
  const label = node('label', '???.md / .xlsx?16 MiB ???');
  label.append(file);
  const list = node('div'),
    view = node('div'),
    status = node('p');
  status.setAttribute('role', 'status');
  const region = node('fieldset');
  region.append(
    node('legend', ownerId ? '???????' : '???????'),
    label,
    button('?????', () =>
      run(async () => {
        const data = file.files[0];
        if (!data || !data.size || data.size > 16 * 1024 * 1024)
          throw new Error('?????16 MiB ????????????????');
        await request({ action: 'upload', name: data.name }, data);
        file.value = '';
        await refresh();
        status.textContent = '?????????????????????????';
      }),
    ),
    status,
    list,
    view,
  );
  container.replaceChildren(region);
  let busy = false;
  async function run(fn) {
    if (busy || signal.aborted) return;
    busy = true;
    region.disabled = true;
    status.textContent = '????';
    try {
      await fn();
      if (status.textContent === '????') status.textContent = '';
    } catch (e) {
      if (!signal.aborted) status.textContent = e.message;
    } finally {
      busy = false;
      region.disabled = false;
    }
  }
  async function request(params = {}, body) {
    if (!token || !projectId) throw new Error('???????????????');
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
      select.setAttribute('aria-label', '????????');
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
          node('p', '??100??30???????????????????TSV????? [??] ???????'),
          table,
        );
      };
      view.append(select);
      select.onchange();
    } else renderMarkdown(content, text);
    view.append(content);
    if (onImport)
      view.append(
        button('????????', () =>
          run(async () => {
            if (!confirm('?????????????????? ????????????')) return;
            const current = await request();
            if (!current.some((i) => i.id === item.id)) throw new Error('?????????????');
            signal.throwIfAborted();
            await onImport({ text, attachment: item });
            status.textContent = '???????????????????????';
          }),
        ),
      );
  }
  async function refresh() {
    const items = await request();
    view.replaceChildren();
    list.replaceChildren();
    for (const item of items) {
      const { id, name, size } = item;
      const row = node('div', name + '?' + size + ' ????');
      row.append(
        button('?????', () =>
          run(async () => show(item, await request({ action: 'preview', id }))),
        ),
        button('?????', () =>
          run(async () => {
            const blob = await request({ action: 'download', id });
            const link = node('a');
            link.href = URL.createObjectURL(blob);
            link.download = name;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 30000);
          }),
        ),
        button('??', () =>
          run(async () => {
            if (!confirm('???' + name + '?????????')) return;
            await request({ action: 'delete', id }, '');
            await refresh();
          }),
        ),
      );
      list.append(row);
    }
  }
  run(refresh);
  return () => {
    controller.abort();
    region.remove();
  };
}
