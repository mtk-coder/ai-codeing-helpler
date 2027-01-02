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
  if (!options.length) return () => [];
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
  // 選択または修正した文案。取り下げるときに控えとして示す。
  return () =>
    options
      .filter(({ box, finding, proposal }) => box.checked || proposal.value !== finding.after)
      .map(({ proposal }) => proposal.value);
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
  // 提案を表示している間だけ、選択または修正した文案を返す関数を持つ。
  let drafts;
  const nav = document.getElementById('app-nav');
  function ready() {
    return nav.dataset.projectState === 'ready' && nav.dataset.activeProjectId === projectId();
  }
  const undo = editor && mountUndo(box, editor, projectId, ready);
  // チェックの欄が隠れても読めるように、反映しなかった理由と文案は欄の外に示す。
  const notice = node('div');
  notice.className = 'draft-notice';
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  box.after(notice);
  function clearNotice() {
    notice.hidden = true;
    notice.replaceChildren();
  }
  function withdrawn(texts) {
    const close = node('button', '控えを閉じる');
    close.onclick = clearNotice;
    notice.replaceChildren(
      node(
        'p',
        '案件・設定・下書きのいずれかが変わったため、AIの提案を反映していません。入力中の下書きは残しています。' +
          '続ける場合は「送信内容を確認」からやり直してください。ボタンがない場合は、プロジェクト管理の初期設定を確認してください。',
      ),
      node('p', '選択または修正した文案の控えです。必要な部分をコピーして使えます。'),
      ...texts.map((text) => node('pre', text)),
      close,
    );
    notice.hidden = false;
    reveal(notice);
  }
  // 案件の再確認中や保存中は結論を出さず、終わるまで待つ。
  async function settled() {
    const waiting = () =>
      box.isConnected &&
      (nav.dataset.projectState === 'loading' || editor.closest('[inert], [hidden]'));
    while (waiting())
      await new Promise((resolve) => {
        const observer = new document.defaultView.MutationObserver(() => {
          if (waiting()) return;
          observer.disconnect();
          resolve();
        });
        observer.observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributeFilter: ['hidden', 'inert', 'data-project-state'],
        });
      });
  }
  function reset() {
    ++generation;
    drafts = undefined;
    clearTimeout(timer);
    output.replaceChildren();
    preview.disabled = false;
    box.hidden = !version || !ready() || !supported();
  }
  async function refresh() {
    const serial = ++statusRequest;
    // 同じ案件の再確認では提案を残す。確認が終わると、この関数がもう一度呼ばれる。
    if (drafts && nav.dataset.projectState === 'loading') return;
    let state;
    let failed = false;
    try {
      if (ready()) state = await api(path);
    } catch {
      /* 設定不明なら停止する */
      failed = true;
    }
    if (serial !== statusRequest) return;
    // 反映の直前に必ず照合し直すため、一時的な通信の失敗では提案と修正中の文案を捨てない。
    if (failed && drafts) return watch();
    const next =
      state?.enabled && state.projectId === projectId() && ready() ? state.version : undefined;
    if (next !== version) {
      const texts = drafts?.();
      version = next;
      reset();
      if (texts?.length) withdrawn(texts);
    }
    if (next && output.childNodes.length) watch();
  }
  function watch() {
    clearTimeout(timer);
    timer = setTimeout(refresh, 3000);
  }
  // 別の資料を開くなど、画面側が対象を変えたときは控えも片付ける。
  function discard() {
    clearNotice();
    reset();
  }
  function invalidate(event) {
    if (!box.contains(event.target)) reset();
  }
  form.addEventListener('input', invalidate);
  form.addEventListener('change', invalidate);
  form.addEventListener('reset', discard);
  nav.addEventListener('ach:project-state', refresh);
  window.addEventListener('pagehide', reset);
  provider.oninput = (event) => {
    event.stopPropagation();
    reset();
  };
  provider.onchange = reset;
  cancel.onclick = reset;
  preview.onclick = async () => {
    discard();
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
          drafts = display(
            output,
            response.findings,
            editor &&
              (async (selected) => {
                const texts = drafts?.() ?? selected.map(({ after }) => after);
                let content;
                // 定期の再確認とは別に照合する。重なった再確認に取り消されず、最後に確かめた状態で決める。
                do {
                  await settled();
                  if (!box.isConnected) return;
                  if (!valid()) return withdrawn(texts);
                  content = revised(input.draft.content, selected);
                  let state;
                  try {
                    state = await api(path);
                  } catch {
                    if (generation === id)
                      throw new Error(
                        '案件と設定を確認できないため、反映していません。接続を確認して、もう一度「選択した提案を反映」を押してください。',
                      );
                  }
                  if (!box.isConnected) return;
                  if (
                    generation !== id ||
                    !state.enabled ||
                    state.projectId !== input.projectId ||
                    state.version !== input.version
                  ) {
                    if (generation === id) reset();
                    withdrawn(texts);
                    return refresh();
                  }
                } while (
                  nav.dataset.projectState === 'loading' ||
                  editor.closest('[inert], [hidden]')
                );
                if (!valid()) return withdrawn(texts);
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
    reset: discard,
    refresh,
    undo,
    dispose() {
      ++statusRequest;
      reset();
      nav.removeEventListener('ach:project-state', refresh);
      window.removeEventListener('pagehide', reset);
      form.removeEventListener('input', invalidate);
      form.removeEventListener('change', invalidate);
      form.removeEventListener('reset', discard);
      undo?.dispose();
      notice.remove();
      box.remove();
    },
  };
}
