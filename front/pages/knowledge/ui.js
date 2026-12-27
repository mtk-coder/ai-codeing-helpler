import { api } from '../../api/client.js';

const post = (data) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
});

function render(doc, request, projectId, entry, lists) {
  const section = doc.querySelector('template').content.cloneNode(true);
  const form = section.querySelector('form');
  const { text, checklistId } = form.elements;
  const button = form.querySelector('button');
  const message = form.querySelector('p');
  const category = Array.from(doc.querySelector('[name=category]').options).find(
    (o) => o.value === entry.category,
  );
  section.querySelector('.eyebrow').textContent = category.textContent;
  section.querySelector('h2').textContent = entry.title;
  section.querySelector('.source').textContent = [
    entry.id,
    '出典 ' + (entry.sourceId ?? '手動登録'),
    ...entry.specIds,
  ].join(' / ');
  section.querySelector('.cause').textContent = entry.cause;
  section.querySelector('.solution').textContent = entry.solution;
  text.value = entry.proposal;
  const added = section.querySelector('.added');
  const displayed = new Set();
  function showItem(list, item) {
    if (item.sourceKnowledgeId !== entry.id || displayed.has(item.id)) return;
    displayed.add(item.id);
    const line = doc.createElement('p');
    line.textContent =
      '追加済み：' + list.title + ' (' + list.id + ') / ' + item.id + ' — ' + item.text;
    added.append(line);
  }
  for (const list of lists) {
    for (const item of list.items) showItem(list, item);
    const option = doc.createElement('option');
    option.value = list.id;
    option.textContent = list.purpose + ' · ' + list.title;
    checklistId.append(option);
  }
  button.disabled = !lists.length;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (button.disabled || !checklistId.value || !text.value.trim()) return;
    button.disabled = true;
    message.textContent = '';
    const destination = lists.find((list) => list.id === checklistId.value);
    try {
      const { created, item } = await request(
        '/api/inspection',
        post({
          action: 'addItem',
          projectId,
          checklistId: destination.id,
          text: text.value.trim(),
          sourceKnowledgeId: entry.id,
        }),
      );
      showItem(destination, item);
      message.textContent =
        (created ? '追加しました。' : '登録済みです。既存の出典を保持しました。') +
        item.id +
        ' / 出典 ' +
        (item.sourceKnowledgeId ?? 'なし');
    } catch (e) {
      message.textContent = e.message;
    } finally {
      button.disabled = false;
    }
  };
  return section;
}

export async function start(doc, request) {
  const record = doc.querySelector('#record');
  const search = doc.querySelector('#search');
  const status = doc.querySelector('#status');
  const warning = doc.querySelector('#warning');
  const results = doc.querySelector('#results');
  let projectId;
  async function refresh() {
    const params = new URLSearchParams({ q: search.elements.q.value });
    if (projectId) params.set('projectId', projectId);
    const data = await request('/api/knowledge?' + params);
    projectId = data.projectId;
    doc.querySelector('#project').textContent = data.name;
    let lists = [];
    try {
      lists = (await request('/api/inspection?' + new URLSearchParams({ projectId }))).checklists;
      warning.textContent = lists.length ? '' : '追加先の観点表がありません。';
    } catch (e) {
      warning.textContent = '観点表を取得できません。' + e.message;
    }
    results.replaceChildren(
      ...data.entries.map((entry) => render(doc, request, projectId, entry, lists)),
    );
    status.textContent = data.entries.length + ' 件の事例';
  }
  async function run(event) {
    event?.preventDefault();
    const buttons = [record, search].map((form) => form.querySelector('button'));
    buttons.forEach((b) => (b.disabled = true));
    let saved = false;
    try {
      if (event?.target === record) {
        const input = Object.fromEntries(new doc.defaultView.FormData(record));
        await request('/api/knowledge', post({ ...input, projectId }));
        saved = true;
        record.reset();
        search.reset();
      }
      await refresh();
      if (saved) status.textContent = '登録しました。' + status.textContent;
    } catch (e) {
      status.textContent = (saved ? '登録済みです。再取得に失敗しました。' : '') + e.message;
    } finally {
      buttons.forEach((b) => (b.disabled = false));
    }
  }
  record.onsubmit = search.onsubmit = run;
  await run();
}
if (typeof document !== 'undefined') start(document, api);
