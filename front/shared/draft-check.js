import { mountUndo, settled, waiting } from './draft-undo.js';
import { api } from '/static/api/client.js';
import { createFold, reveal } from './fold.js';

const path = '/api/draft-check';
// 結果を受け取る前に画面が読み込み直されたことを、次の画面で示すための印。内容は残さない。
const sentKey = 'ach-draft-sent';
function markSent(value) {
  const { sessionStorage } = document.defaultView;
  try {
    const marked = sessionStorage.getItem(sentKey) !== null;
    if (value) sessionStorage.setItem(sentKey, '1');
    else sessionStorage.removeItem(sentKey);
    return marked;
  } catch {
    return false; // 保存領域を使えない場合は、読み込み直した後の案内だけを省く
  }
}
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
  // AIに送信して、結果をまだ示していない間だけ true にする。
  let sending = false;
  // 画面側が対象を変えるか、確認をやり直すたびに進める。前の対象の案内を新しい対象に出さない。
  let subject = 0;
  // 読み込み直した後の案内は資料によらないため、資料を開いても残す。
  let pinned = false;
  // 送信済みと示している間は、その文を持つ。続けて届く操作で案内を失わない。
  let told = '';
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
    pinned = false;
    told = '';
    notice.hidden = true;
    notice.replaceChildren();
  }
  const area = editor ?? form;
  // 操作していた欄が消えた場合だけ、理由の先頭へ移る。ほかの欄に入力している間は移さない。
  function announce(reason, rest, focus, name = '案内を閉じる') {
    const close = node('button', name);
    close.onclick = () => {
      clearNotice();
      const back = editor ?? (box.hidden ? form.querySelector('textarea, input, select') : preview);
      back?.focus();
    };
    const lead = node('p', reason);
    lead.tabIndex = -1;
    notice.replaceChildren(lead, ...rest, close);
    notice.hidden = false;
    reveal(notice);
    if (!focus) return;
    lead.focus({ preventScroll: true });
    lead.scrollIntoView?.({ block: 'start' });
  }
  const idle = () =>
    !document.activeElement ||
    document.activeElement === document.body ||
    box.contains(document.activeElement);
  function withdrawn(texts, focus) {
    announce(
      '案件・設定・下書きのいずれかが変わったため、AIの提案を反映していません。入力中の下書きは残しています。' +
        '続ける場合は「送信内容を確認」からやり直してください。ボタンがない場合は、プロジェクト管理の初期設定を確認してください。',
      [
        node('p', '選択または修正した文案の控えです。必要な部分をコピーして使えます。'),
        ...texts.map((text) => node('pre', text)),
      ],
      focus,
      '控えを閉じる',
    );
  }
  const possible = 'AIへの送信は済んでいる可能性があります。';
  function unseen(answered, focus) {
    told = answered ? 'AIへの送信は済んでいます。' : possible;
    announce(
      '案件・設定・下書き・送信先のAIのいずれかが変わったため、AIチェックの結果を表示していません。' +
        told,
      [
        node(
          'p',
          '「送信内容を確認」からやり直すと、もう一度送信します。ボタンがない場合は、プロジェクト管理の初期設定を確認してください。',
        ),
      ],
      focus,
    );
  }
  function reset() {
    ++generation;
    drafts = undefined;
    sending = false;
    clearTimeout(timer);
    output.replaceChildren();
    preview.disabled = false;
    box.hidden = !version || !ready() || !supported();
  }
  // 結果を待つ間に条件が変わったら、送信済みであることを示す。
  function interrupt() {
    const focus = sending && idle();
    const sent = sending;
    reset();
    if (sent) unseen(false, focus);
  }
  async function refresh() {
    const serial = ++statusRequest;
    // 同じ案件の再確認では提案と送信中の表示を残す。確認が終わると、この関数がもう一度呼ばれる。
    if ((drafts || sending) && nav.dataset.projectState === 'loading') return;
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
    if (failed && (drafts || sending)) return watch();
    const next =
      state?.enabled && state.projectId === projectId() && ready() ? state.version : undefined;
    if (next !== version) {
      const texts = drafts?.();
      const focus = box.contains(document.activeElement);
      version = next;
      interrupt();
      if (texts?.length) withdrawn(texts, focus);
    }
    if (next && output.childNodes.length) watch();
  }
  function watch() {
    clearTimeout(timer);
    timer = setTimeout(refresh, 3000);
  }
  // 資料によらない案内。別の資料を開いても残し、資料の名前や文案は示さない。
  function pin(reason) {
    announce(reason, [node('p', '「送信内容を確認」からやり直すと、もう一度送信します。')]);
    pinned = true;
  }
  // 保存や別の資料を開くなど、画面側が対象を変えたときは控えを片付け、送信済みの案内だけを残す。
  function discard() {
    subject++;
    const sent = told || (sending && possible);
    reset();
    if (pinned) return;
    clearNotice();
    if (sent)
      pin(
        '保存や資料の切替などの操作をしたため、前に送信したAIチェックの結果を表示していません。' +
          sent,
      );
  }
  function invalidate(event) {
    if (!box.contains(event.target)) interrupt();
  }
  form.addEventListener('input', invalidate);
  form.addEventListener('change', invalidate);
  form.addEventListener('reset', discard);
  nav.addEventListener('ach:project-state', refresh);
  window.addEventListener('pagehide', reset);
  provider.oninput = (event) => {
    event.stopPropagation();
    interrupt();
  };
  provider.onchange = interrupt;
  cancel.onclick = reset;
  preview.onclick = async () => {
    clearNotice();
    discard();
    if (box.hidden) return;
    const id = generation;
    const own = subject;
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
    // 定期の再確認とは別に照合する。重なった再確認に取り消されず、最後に確かめた状態で決める。
    async function confirm() {
      const closed = () => subject !== own || !box.isConnected;
      do {
        await settled(nav, area, box);
        if (closed()) return 'closed';
        if (!valid()) return 'changed';
        let state;
        try {
          state = await api(path);
        } catch {
          if (closed()) return 'closed';
          if (generation !== id) return 'changed';
          if (waiting(nav, area)) continue;
          return 'unknown';
        }
        if (closed()) return 'closed';
        if (
          generation !== id ||
          !state.enabled ||
          state.projectId !== input.projectId ||
          state.version !== input.version
        ) {
          if (generation === id) reset();
          refresh();
          return 'changed';
        }
      } while (waiting(nav, area));
      return valid() ? 'same' : 'changed';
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
        sending = true;
        markSent(true);
        let response;
        let problem;
        try {
          response = await post({
            ...input,
            action: 'send',
            approved: true,
            confirmation: result.confirmation,
          });
        } catch (error) {
          problem = error;
        }
        try {
          const outcome = await confirm();
          if (outcome === 'closed') return;
          // 一時的に確認できないだけなら、届いた結果を捨てない。反映の直前には必ず照合する。
          if (outcome === 'changed')
            return unseen(
              !problem || problem.message.startsWith('AIへの送信は済んでいます'),
              idle(),
            );
          sending = false;
          if (problem) return failure(problem);
          drafts = display(
            output,
            response.findings,
            editor &&
              (async (selected) => {
                const texts = drafts?.() ?? selected.map(({ after }) => after);
                const content = revised(input.draft.content, selected);
                const outcome = await confirm();
                if (outcome === 'closed') return;
                if (outcome === 'changed') return withdrawn(texts, idle());
                if (outcome === 'unknown')
                  throw new Error(
                    '案件と設定を確認できないため、反映していません。接続を確認して、もう一度「選択した提案を反映」を押してください。',
                  );
                undo.remember(input.draft.content, selected, input.version, content);
                editor.dispatchEvent(new Event('input', { bubbles: true }));
                editor.focus();
                output.textContent = '選択した提案を下書きに反映しました。未保存です。';
              }),
          );
          preview.disabled = false;
          watch();
        } catch (error) {
          failure(error);
        } finally {
          markSent(false);
        }
      };
    } catch (error) {
      failure(error);
    }
  };
  if (markSent(false)) {
    pin(
      '結果を受け取る前に案件が変わったか、画面を離れたため、前に送信したAIチェックの結果を表示していません。' +
        possible,
    );
  }
  refresh();
  return {
    reset: discard,
    interrupt,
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
