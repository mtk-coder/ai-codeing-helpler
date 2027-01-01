import { bindFold, reveal } from '../../shared/fold.js';

export function evidence(row) {
  return row.proposal.sources
    .map((s) => s.title + '（' + s.id + '・' + s.line + '行目） ' + s.text)
    .join('\n');
}

function summarizeCandidates(doc) {
  const boxes = Array.from(doc.getElementById('candidates').querySelectorAll('input'));
  const unsure = boxes.filter((box) => box.dataset.incomplete).length;
  doc.getElementById('candidates-count').textContent =
    boxes.filter((box) => box.checked).length + ' / ' + boxes.length + '件を選択';
  doc.getElementById('candidates-note').textContent = unsure ? '未確認 ' + unsure + '件' : '';
}
export const bindCandidates = (doc) =>
  bindFold(doc.getElementById('candidates-fold'), 'testing-candidates');

export function resetProposals(doc) {
  const form = doc.getElementById('register');
  form.hidden = true;
  form.reset();
  form.querySelector('button').disabled = true;
  form.querySelector('[role=alert]').textContent = '';
  doc.getElementById('candidates').replaceChildren();
  summarizeCandidates(doc);
  doc.getElementById('evidence').textContent = '';
  doc.getElementById('spec').replaceChildren();
  doc.getElementById('proposal-status').textContent = '';
}

export function setupProposals(doc, records, enabled, request, projectId, current, bind) {
  const get = (id) => doc.getElementById(id);
  const fields = get('generate').elements;
  const form = get('register');
  const status = get('proposal-status');
  const spec = get('spec');
  const kind = get('proposal-kind');
  const preview = get('preview');
  const submit = form.querySelector('button');
  const confirmed = form.elements.confirmed;
  let revision = 0;
  function invalidate() {
    revision++;
    resetProposals(doc);
    const ids = (field) => records.find((r) => r.id === fields[field].value)?.specIds ?? [];
    const shared = ids('changeId').filter((id) => ids('designId').includes(id));
    for (const id of shared) {
      const option = doc.createElement('option');
      option.value = id;
      option.textContent = (records.find((r) => r.id === id)?.title ?? '未確認') + ' · ' + id;
      spec.append(option);
    }
    preview.disabled = !enabled || !shared.length;
    status.textContent = !enabled
      ? 'generate_test_cases はオフです。設定 → Tool設定で有効にしてください。'
      : !shared.length
        ? '変更案と設計に共通の仕様が必要です。'
        : '';
  }
  get('generate').onchange = (event) => {
    if (
      !['changeId', 'designId', 'checklistId', 'itemId', 'spec', 'proposalKind'].includes(
        event.target.name,
      )
    )
      return;
    const selected = spec.value;
    invalidate();
    if ([...spec.options].some((o) => o.value === selected)) spec.value = selected;
  };
  invalidate();
  const selected = () =>
    Array.from(form.querySelectorAll('[name=candidate]:checked'), (box) => box.value);
  form.onchange = (event) => {
    if (event.target !== confirmed) confirmed.checked = false;
    submit.disabled = !confirmed.checked || !selected().length;
    summarizeCandidates(doc);
  };
  preview.onclick = async () => {
    const ticket = ++revision;
    const source = {
      changeId: fields.changeId.value,
      designId: fields.designId.value,
      specIds: [spec.value],
      kind: kind.value,
      selectedItems: [{ checklistId: fields.checklistId.value, itemId: fields.itemId.value }],
    };
    if (preview.disabled || !current()) return;
    preview.disabled = true;
    form.hidden = true;
    status.textContent = '候補を作成中…';
    try {
      const { candidates } = await request('/api/testing/generate_test_cases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, ...source }),
      });
      if (!current() || revision !== ticket) return;
      const list = get('candidates');
      list.replaceChildren();
      for (const row of candidates) {
        const label = doc.createElement('label');
        const box = doc.createElement('input');
        box.type = 'checkbox';
        box.name = 'candidate';
        box.value = row.proposal.key;
        if (row.proposal.incomplete) box.dataset.incomplete = 'true';
        label.append(box, ' ' + row.title);
        const details = doc.createElement('pre');
        details.textContent = [
          '前提条件：' + row.precondition,
          '入力：' + row.input,
          ...row.steps.map((s, i) => i + 1 + '. ' + s),
          '期待結果：' + row.expected,
          ...(row.proposal.reason ? [row.proposal.reason] : []),
          ...(row.proposal.incomplete ? ['未確認のため実測値の記録不可'] : []),
        ].join('\n');
        list.append(label, details);
      }
      summarizeCandidates(doc);
      // 作成を頼んだ直後の結果を、閉じた中に出さない。
      reveal(list);
      get('evidence').textContent = evidence(candidates[0]);
      status.textContent =
        candidates.length + '件の候補を作成しました。登録済みのケースは再利用します。';
      confirmed.checked = false;
      submit.disabled = true;
      form.hidden = false;
      bind(form, 'register', () => ({
        ...source,
        selected: selected(),
        confirmed: confirmed.checked,
      }));
      form.scrollIntoView?.({ block: 'nearest' });
    } catch (error) {
      if (!current() || revision !== ticket) return;
      status.textContent = error.message;
      reveal(status);
    } finally {
      if (current() && revision === ticket) preview.disabled = false;
    }
  };
}
