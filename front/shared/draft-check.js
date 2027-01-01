import { mountUndo } from './draft-undo.js';
import { api } from '/static/api/client.js';
import { createFold, reveal } from './fold.js';

const path = '/api/draft-check';
const post = (body) =>
  api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
function node(tag, text = '') {
  const item = document.createElement(tag);
  item.textContent = text;
  if (tag === 'button') item.type = 'button';
  return item;
}

// すべての範囲を元の本文で照合してから末尾順に適用する。
export function revised(content, changes) {
  if (!changes.length) throw new Error('反映する提案を選んでください。');
  const ranges = changes
    .map(({ before, after }) => {
      const start = content.indexOf(before);
      if (
        !before?.trim() ||
        !after?.trim() ||
        before === after ||
        start < 0 ||
        content.lastIndexOf(before) !== start ||
        after.includes('\r')
      )
        throw new Error(
          '変更箇所を一意に特定できないか、変更がありません。選択を見直してください。',
        );
      return { start, end: start + before.length, after };
    })
    .sort((a, b) => b.start - a.start);
  let boundary = content.length;
  let result = content;
  for (const { start, end, after } of ranges) {
    if (end > boundary)
      throw new Error('変更箇所が重なっています。どちらか一方を選択してください。');
    result = result.slice(0, start) + after + result.slice(end);
    boundary = start;
  }
  return result;
}

function display(output, findings, apply) {
  output.replaceChildren(
    node(
      'p',
      findings.length ? 'AIの参考意見です。必要な内容だけご自身で反映してください。' : '指摘なし',
    ),
  );
  const options = [];
  const fold = createFold('draft-findings', '指摘の一覧', { heading: 'strong' });
  fold.count.textContent = findings.length + '件';
  if (findings.length) output.append(fold.element);
  const submit = node('button', '選択した提案を反映');
  const message = node('p', '反映先は下書きです。内容を確認して別途保存してください。');
  submit.disabled = true;
  const chosen = () => options.filter((item) => item.box.checked);
  for (const finding of findings) {
    const { kind, location, reason, example, before, after } = finding;
    fold.element.append(
      node('strong', kind === 'missing' ? '不足機能の可能性' : '任意の改善案'),
      node('p', '該当箇所　' + location),
      node('p', '理由　' + reason),
      node('p', '追記例　' + example),
    );
    if (!apply) continue;
    const label = node('label', 'この提案を選択（' + location + '）');
    const box = node('input');
    box.type = 'checkbox';
    box.autocomplete = 'off';
    box.oninput = (event) => event.stopPropagation();
    box.onchange = () => {
      submit.disabled = !chosen().length;
      fold.note.textContent = chosen().length ? '選択 ' + chosen().length + '件' : '';
    };
    const number = options.length + 1;
    const proposal = node('textarea');
    proposal.rows = 3;
    proposal.value = after;
    const edit = node('label', '提案' + number + 'の反映本文案');
    edit.append(proposal);
    const updated = node('pre', proposal.value);
    proposal.oninput = (event) => {
      event.stopPropagation();
      updated.textContent = proposal.value;
      proposal.removeAttribute('aria-invalid');
      message.textContent = '選択した変更後の本文だけを下書きに反映します。';
    };
    options.push({ box, finding, proposal, number });
    label.prepend(box);
    fold.element.append(
      node('p', '変更前'),
      node('pre', before),
      edit,
      node('p', '変更後'),
      updated,
      label,
    );
  }
  // 前の指摘を閉じていても、新しい結果は開いて示す。
  reveal(findings.length ? fold.element : output);
  if (!options.length) return;
  output.append(message, submit);
  submit.onclick = async () => {
    if (submit.disabled || !chosen().length) return;
    const selected = chosen();
    const blank = selected.find((item) => !item.proposal.value.trim());
    if (blank) {
      blank.proposal.setAttribute('aria-invalid', 'true');
      fold.element.open = true;
      message.textContent =
        '提案' + blank.number + 'の反映本文案を入力してください。どの提案も反映していません。';
      blank.proposal.focus();
      return;
    }
    submit.disabled = true;
    for (const { box, proposal } of options) box.disabled = proposal.disabled = true;
    try {
      await apply(
        selected.map(({ finding, proposal }) => ({
          before: finding.before,
          after: proposal.value,
        })),
      );
    } catch (error) {
      message.textContent = error.message;
      reveal(message);
    } finally {
      for (const { box, proposal } of options) box.disabled = proposal.disabled = false;
      submit.disabled = !chosen().length;
    }
  };
}

// フォームの保存状態に触れず、入力を読むのは利用者が操作したときだけ。
export function mountCheck(anchor, projectId, supported, read, editor) {
  const form = anchor.closest('form');
  const box = node('div');
  box.className = 'draft-check';
  box.hidden = true;
  anchor.after(box);
  const label = node('label', '下書きのチェックに使うAI');
  const provider = node('select');
  provider.append(node('option', 'Codex'), node('option', 'Claude'));
  label.append(provider);
  const preview = node('button', '送信内容を確認');
  const output = node('div');
  output.setAttribute('role', 'status');
  const send = node('button', '承認して送信');
  const cancel = node('button', '取り消す');
  box.append(label, preview, output);
  let generation = 0;
  let statusRequest = 0;
  let version;
  let timer;
  const nav = document.getElementById('app-nav');
  function ready() {
    return nav.dataset.projectState === 'ready' && nav.dataset.activeProjectId === projectId();
  }
  const undo = editor && mountUndo(box, editor, projectId, ready);
  function reset() {
    ++generation;
    clearTimeout(timer);
    output.replaceChildren();
    preview.disabled = false;
    box.hidden = !version || !ready() || !supported();
  }
  async function refresh() {
    const serial = ++statusRequest;
    let state;
    try {
      if (ready()) state = await api(path);
    } catch {
      /* 設定不明なら停止する */
    }
    if (serial !== statusRequest) return;
    const next =
      state?.enabled && state.projectId === projectId() && ready() ? state.version : undefined;
    if (next !== version) {
      version = next;
      reset();
    }
    if (next && output.childNodes.length) watch();
    return next;
  }
  function watch() {
    clearTimeout(timer);
    timer = setTimeout(refresh, 3000);
  }
  function invalidate(event) {
    if (!box.contains(event.target)) reset();
  }
  form.addEventListener('input', invalidate);
  form.addEventListener('change', invalidate);
  form.addEventListener('reset', reset);
  nav.addEventListener('ach:project-state', refresh);
  window.addEventListener('pagehide', reset);
  provider.oninput = (event) => {
    event.stopPropagation();
    reset();
  };
  provider.onchange = reset;
  cancel.onclick = reset;
  preview.onclick = async () => {
    reset();
    if (box.hidden) return;
    const id = generation;
    const input = { projectId: projectId(), version, provider: provider.value, draft: read() };
    const snapshot = JSON.stringify(input.draft);
    function valid() {
      if (generation !== id || !box.isConnected || version !== input.version) return false;
      if (
        ready() &&
        supported() &&
        provider.value === input.provider &&
        JSON.stringify(read()) === snapshot
      )
        return true;
      reset();
      return false;
    }
    function failure(error) {
      if (!valid()) return;
      preview.disabled = false;
      output.textContent =
        'チェックできませんでした。' + (error.status ? error.message : '接続を確認してください。');
      reveal(output);
    }
    preview.disabled = true;
    output.textContent = '送信内容を準備しています…';
    watch();
    try {
      const first = await post({ ...input, action: 'preview' });
      if (!valid()) return;
      const result = await post({
        ...input,
        action: 'providerPreview',
        confirmation: first.confirmation,
      });
      await refresh();
      if (!valid()) return;
      output.replaceChildren(
        node('p', '送信先　' + result.endpoint + ' ／ ' + result.payload.model),
        node('p', '以下の内容を外部に送信します。機密情報を含まないことを確認してください。'),
        node('pre', JSON.stringify(result.payload, null, 2)),
        send,
        cancel,
      );
      reveal(output);
      send.onclick = async () => {
        if (!valid() || !output.contains(send)) return;
        output.textContent = 'AIチェック中…';
        try {
          const response = await post({
            ...input,
            action: 'send',
            approved: true,
            confirmation: result.confirmation,
          });
          if (!valid()) return;
          await refresh();
          if (!valid()) return;
          display(
            output,
            response.findings,
            editor &&
              (async (selected) => {
                if (!valid()) return;
                const content = revised(input.draft.content, selected);
                const latest = await refresh();
                if (!valid() || latest !== input.version || editor.closest('[inert], [hidden]'))
                  return;
                undo.remember(input.draft.content, selected, input.version, content);
                editor.dispatchEvent(new Event('input', { bubbles: true }));
                editor.focus();
                output.textContent = '選択した提案を下書きに反映しました。未保存です。';
              }),
          );
          preview.disabled = false;
        } catch (error) {
          failure(error);
        }
      };
    } catch (error) {
      failure(error);
    }
  };
  refresh();
  return {
    reset,
    refresh,
    undo,
    dispose() {
      ++statusRequest;
      reset();
      nav.removeEventListener('ach:project-state', refresh);
      window.removeEventListener('pagehide', reset);
      form.removeEventListener('input', invalidate);
      form.removeEventListener('change', invalidate);
      form.removeEventListener('reset', reset);
      undo?.dispose();
      box.remove();
    },
  };
}
