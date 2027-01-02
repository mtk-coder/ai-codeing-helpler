import { showGeneration } from '/static/utils/dom.js';
import { api } from '/static/api/client.js';
import { createFold } from '/static/shared/fold.js';

const purposes = {
  implementation: '実装',
  review: 'レビュー',
  security: 'セキュリティ',
  test: 'テスト',
};
const kinds = {
  design: ['設計書', 'design', '入力の検証', '保存処理の前に未入力を検出する。'],
  spec: ['仕様書', 'design', '顧客情報の保存', '名前が空なら保存せずエラーを表示する。'],
  inspection: [
    '観点表',
    'inspection',
    '入力検証',
    '空白だけの名前を拒否する\n保存前に入力を検証する',
  ],
  rule: ['規約', 'ai-rules', '命名規約', '関数名は動詞で始める。'],
};
const attachmentsPath = '/shared/attachments.js';

function element(tag, text = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

function field(parent, label, control) {
  const wrap = element('label', label);
  wrap.append(control);
  parent.append(wrap);
  return control;
}

function option(select, value, text) {
  const item = element('option', text);
  item.value = value;
  select.append(item);
}

function payload(kind, title, text, purpose) {
  if (kind === 'design') return { type: 'DESIGN', title, content: text };
  if (kind === 'spec') return { type: 'SPEC', title, content: text };
  if (kind === 'rule') return { kind: 'RULE', title, text };
  const items = text
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean)
    .map((text) => ({ text }));
  return { title, purpose, items };
}

async function catalog(projectId) {
  const query = '?' + new URLSearchParams({ projectId });
  const [design, inspection, rules] = await Promise.all(
    ['design', 'inspection', 'ai-rules'].map((path) =>
      api('/api/' + path + query, { cache: 'no-store' }),
    ),
  );
  if (inspection.projectId !== projectId || rules.projectId !== projectId)
    throw new Error('作業対象を再確認してください。');
  return {
    design: design.documents.filter((d) => d.type === 'DESIGN'),
    spec: design.documents.filter((d) => d.type === 'SPEC'),
    inspection: inspection.checklists,
    rule: rules.rules,
  };
}

// 欠落・明示なし・削除済みを区別し、変更したキーだけを上書きする。
function choices(container, kind, rows, defaults) {
  const key = kind === 'spec' ? 'specIds' : 'ruleIds';
  const configured = kind === 'inspection' ? defaults.checklistIds : defaults[key];
  const edits = [];
  const missing = [];
  if (kind === 'inspection') {
    for (const [purpose, name] of Object.entries(purposes)) {
      const select = field(container, name, element('select'));
      select.setAttribute('aria-label', name + 'の初期観点表');
      const value = configured?.[purpose];
      option(select, '', '自動選択');
      option(select, 'none', '指定なし');
      const tables = rows.filter((item) => item.purpose === purpose);
      for (const item of tables) option(select, item.id, item.title + ' ・ ' + item.id);
      if (value != null && !tables.some((row) => row.id === value)) {
        option(select, 'missing', '参照先なし（変更しなければ保持）');
        missing.push(name);
        select.value = 'missing';
      } else select.value = value === null ? 'none' : (value ?? '');
      let original = select.value;
      edits.push((out) => {
        if (original === select.value) return;
        original = select.value;
        if (
          configured !== undefined &&
          (!configured || typeof configured !== 'object' || Array.isArray(configured))
        )
          throw new Error('既存の観点表設定を詳細設定で確認してください。');
        out.checklistIds = { ...out.checklistIds };
        if (select.value === '') delete out.checklistIds[purpose];
        else if (select.value === 'missing') out.checklistIds[purpose] = value;
        else out.checklistIds[purpose] = select.value === 'none' ? null : select.value;
      });
    }
  } else {
    const ids = Array.isArray(configured) ? configured : [];
    const controls = new Map();
    const automatic = kind === 'rule' ? field(container, '未指定（自動）', element('input')) : null;
    if (automatic) {
      automatic.type = 'checkbox';
      automatic.checked = configured === undefined;
      container.append(element('p', '自動を外し、何も選ばずに保存すると規約なしになります。'));
    }
    const original = new Set(ids);
    for (const item of rows) {
      const box = field(container, item.title + ' ・ ' + item.id, element('input'));
      box.type = 'checkbox';
      box.value = item.id;
      box.checked = original.has(item.id);
      box.onchange = () => {
        if (automatic) automatic.checked = false;
      };
      controls.set(item.id, box);
    }
    if (automatic)
      automatic.onchange = () => {
        if (automatic.checked) for (const box of controls.values()) box.checked = false;
      };
    for (const id of original) if (!controls.has(id)) missing.push(String(id));
    edits.push((out) => {
      const selected = [...controls].filter(([, box]) => box.checked).map(([id]) => id);
      if (automatic?.checked) {
        delete out[key];
        return;
      }

      if (configured !== undefined && !Array.isArray(configured))
        throw new Error('既存の設定を詳細設定で確認してください。');
      out[key] = selected;
    });
  }
  const status = element(
    'p',
    missing.length
      ? '参照先なし：' + missing.join('、') + '。選び直してください。'
      : rows.length
        ? '作成済み ' + rows.length + ' 件'
        : '未作成。必要なら下から追加してください。',
  );
  container.prepend(status);
  return Object.assign((out) => edits.forEach((edit) => edit(out)), { missing: missing.length });
}

export function mountSetup(root, project, run) {
  const projectId = project.id;
  let defaults = project.defaults ?? {};
  const message = element('p');
  message.setAttribute('role', 'status');
  const forms = element('div');
  const save = element('button', '初期設定を保存');
  save.className = 'primary';
  const retry = element('button', '資料を再取得');
  const dispose = [];
  const drafts = [];
  let closed = false;
  const attachments = import(attachmentsPath).catch(() => null);
  const expected = '?' + new URLSearchParams({ expectedProjectId: projectId });
  let pending = { ...defaults };
  const enabled = field(root, '下書きのAIチェックを使う（送信ごとに確認）', element('input'));
  enabled.type = 'checkbox';
  enabled.checked = defaults.draftCheck === true;
  const checks = new Set();
  enabled.onchange = () => {
    pending.draftCheck = enabled.checked;
    for (const check of checks) check.interrupt();
    message.textContent = '初期設定を保存すると切り替わります。';
  };
  root.append(forms, message, retry, save);

  function panel(kind, rows) {
    const [name, path, sample, example] = kinds[kind];
    const { element: block, count, note } = createFold('projects-setup-' + kind, name, {
      heading: 'span',
      initial: false,
    });
    block.dataset.kind = kind;
    const list = element('div');
    const form = element('form');
    block.append(list, form);
    forms.append(block);
    let read,
      unread = false;
    // 閉じていても、選択した数と選び直しが必要な参照を見分けられるようにする。
    function summarize() {
      count.textContent = rows.length ? '作成済み ' + rows.length + ' 件' : '未作成';
      const key = { spec: 'specIds', rule: 'ruleIds' }[kind];
      const size = key
        ? list.querySelectorAll('input[value]:checked').length
        : Object.values(pending.checklistIds ?? {}).filter(Boolean).length;
      note.textContent = [
        kind !== 'design' && size && '選択 ' + size + '件',
        read?.missing && '参照先なし ' + read.missing + '件',
        unread && '原本を取得できません',
      ]
        .filter(Boolean)
        .join('・');
      note.classList.toggle('attention', unread || Boolean(read?.missing));
    }
    function refresh() {
      list.replaceChildren();
      if (kind === 'design') {
        list.textContent = '出典の関連付けは作成後に設計画面で行えます。';
        summarize();
        return;
      }
      read = choices(list, kind, rows, pending);
      summarize();
    }
    refresh();
    list.onchange = () => {
      try {
        read(pending);
        summarize();
        message.textContent = '初期設定は未保存です。';
      } catch (error) {
        message.textContent = error.message;
        refresh();
      }
    };
    form.append(element('h3', name + 'を追加'));
    if (kind === 'spec')
      form.append(
        element(
          'p',
          '作成時に要件ごとの未着手タスクも登録します。自動計画から参照される仕様書は削除できません。',
        ),
      );
    let purpose;
    if (kind === 'inspection') {
      purpose = field(form, '用途（必須）', element('select'));
      for (const [value, label] of Object.entries(purposes)) option(purpose, value, label);
    }
    const title = field(form, 'タイトル（必須）', element('input'));
    title.required = true;
    title.placeholder = '例：' + sample;
    const text = field(
      form,
      kind === 'inspection' ? '確認項目（必須・1行1項目）' : '本文（必須）',
      element('textarea'),
    );
    text.rows = 4;
    text.placeholder = '例：' + example;
    text.required = true;
    const files = element('div');
    const preview = element('details');
    preview.className = 'fold';
    const output = element('div');
    preview.append(element('summary', '下書きを確認'), output);
    const submit = element('button', name + 'を作成');
    drafts.push(() => title.value || text.value || submit.disabled || purpose?.selectedIndex > 0);
    const status = element('p');
    status.setAttribute('role', 'status');
    form.append(files, preview, submit, status);
    let check;
    import('/static/shared/draft-check.js')
      .then(({ mountCheck }) => {
        if (closed || !form.isConnected) return;
        check = mountCheck(
          text.parentElement,
          () => projectId,
          () => enabled.checked && defaults.draftCheck === true,
          () => {
            const kindName = {
              spec: 'SPEC',
              design: 'DESIGN',
              inspection: 'CHECKLIST',
              rule: 'RULE',
            }[kind];
            const draft = { kind: kindName, title: title.value };
            if (kind === 'inspection')
              return {
                ...draft,
                purpose: purpose.value,
                items: text.value.split(/\r?\n/).filter((line) => line.trim()),
              };
            return { ...draft, content: text.value };
          },
          path === 'design' ? text : null,
        );
        checks.add(check);
        dispose.push(() => {
          checks.delete(check);
          check.dispose();
        });
      })
      .catch(() => {});
    attachments.then((module) => {
      if (closed || !form.isConnected || !module) return;
      const render = () => {
        if (preview.open) module.renderMarkdown(output, text.value);
      };
      preview.ontoggle = render;
      text.oninput = render;
      if (kind === 'design') return;
      dispose.push(
        module.mountAttachments(files, {
          projectId,
          kind,
          onList(ok) {
            unread = !ok;
            summarize();
          },
          onImport: ({ text: value }) => {
            if (closed || !form.isConnected) return;
            check?.reset();
            check?.undo?.clear();
            text.value = value;
            render();
            status.textContent = '下書きに取り込みました。内容を確認して作成してください。';
          },
        }),
      );
    });
    preview.ontoggle = () => {
      output.textContent = text.value;
    };
    text.oninput = () => {
      if (preview.open) output.textContent = text.value;
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      if (!title.value.trim() || !text.value.trim()) {
        status.textContent = 'タイトルと内容を入力してください。';
        return;
      }
      if (
        (kind === 'inspection' &&
          pending.checklistIds !== undefined &&
          (!pending.checklistIds ||
            typeof pending.checklistIds !== 'object' ||
            Array.isArray(pending.checklistIds))) ||
        (kind !== 'design' &&
          kind !== 'inspection' &&
          !Array.isArray(pending[kind === 'spec' ? 'specIds' : 'ruleIds'] ?? []))
      ) {
        status.textContent = '詳細設定で既存の形式を確認してください。';
        return;
      }
      const data = {
        action: 'create',
        projectId,
        ...payload(kind, title.value.trim(), text.value, purpose?.value),
      };
      const undo = check?.undo?.fields();
      const body = JSON.stringify({ ...data, ...undo });
      if (undo?.draftUndo && new TextEncoder().encode(body).length > 16 * 1024 * 1024) {
        status.textContent =
          '取消記録を含む保存上限を超えました。保存を中止しました。下書きを控えるか、反映を元に戻してください。';
        return;
      }
      run(async (check) => {
        status.textContent = '作成中…';
        let accepted = false;
        try {
          const item = await api('/api/' + path + (path === 'design' ? expected : ''), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Registration-Id': globalThis.crypto.randomUUID(),
            },
            body,
          });
          accepted = true;
          if (!item?.id || typeof item.id !== 'string' || !(await check()) || closed) {
            submit.disabled = true;
            status.textContent = '作成結果を再取得してください。';
            return;
          }
          if (!rows.some((row) => row.id === item.id)) rows.push(item);
          // 先に選んだ資料を維持して新しい正本を選択候補に加える。

          if (kind === 'inspection')
            pending.checklistIds = { ...pending.checklistIds, [item.purpose]: item.id };
          else if (kind !== 'design') {
            const key = kind === 'spec' ? 'specIds' : 'ruleIds';
            pending[key] = [...new Set([...(pending[key] ?? []), item.id])];
          }
          refresh();
          form.reset();
          output.replaceChildren();
          status.textContent =
            '作成済み。下の「初期設定を保存」で選択を反映してから移動してください。';
          if (kind === 'design') status.textContent = '設計書を作成しました。';
          showGeneration(status, item.taskGeneration, projectId);
        } catch (error) {
          // サーバーが保存後に応答を失った可能性がある。再送や同名資料への自動紐付けを避ける。
          if (accepted || ![400, 403, 409, 413].includes(error.status)) {
            submit.disabled = true;
            status.textContent =
              '作成結果が不明です。下書きを控えて資料を再取得し、IDを確認してください。';
          } else status.textContent = error.message;
        }
      });
    };
  }

  async function load() {
    save.disabled = true;
    retry.hidden = true;
    message.textContent = '資料を確認中…';
    try {
      const rows = await catalog(projectId);
      if (closed) return;
      for (const kind of ['spec', 'design', 'inspection', 'rule']) panel(kind, rows[kind]);
      message.textContent = '選択を変更したら初期設定を保存してください。';
      save.disabled = false;
    } catch {
      message.textContent = '資料を取得できません。作業対象を確認してください。';
    } finally {
      retry.hidden = false;
    }
  }
  retry.onclick = () => {
    if (forms.childElementCount && !confirm('下書きと未保存の選択を破棄して再取得しますか？'))
      return;
    dispose.splice(0).forEach((fn) => fn());
    drafts.length = 0;
    pending = { ...defaults };
    enabled.checked = defaults.draftCheck === true;
    forms.replaceChildren();
    load();
  };
  save.onclick = () =>
    run(async (check, postProject) => {
      try {
        const out = pending;
        const current = await catalog(projectId);
        for (const [kind, key] of [
          ['spec', 'specIds'],
          ['rule', 'ruleIds'],
        ]) {
          if (
            out[key] !== defaults[key] &&
            out[key]?.some((id) => !current[kind].some((row) => row.id === id))
          )
            throw new Error('資料が変更されました。再取得してください。');
        }
        for (const purpose of Object.keys(purposes)) {
          const id = out.checklistIds?.[purpose];
          if (
            id != null &&
            id !== defaults.checklistIds?.[purpose] &&
            !current.inspection.some((row) => row.id === id && row.purpose === purpose)
          )
            throw new Error('観点表が変更されました。再取得してください。');
        }
        if (!(await check())) return;
        await postProject({ action: 'update', id: projectId, defaults: out });
        if (await check()) {
          message.textContent = '初期設定を保存しました。';
          defaults = structuredClone(out);
          for (const check of checks) {
            check.interrupt();
            check.refresh();
          }
          return defaults;
        }
      } catch (error) {
        message.textContent =
          '初期設定の保存を確認できません。作成済み資料は再作成せず、選択を確認して再試行してください。' +
          error.message;
      }
    });
  load();
  return {
    hasDraft: () =>
      JSON.stringify(pending) !== JSON.stringify(defaults) || drafts.some((hasInput) => hasInput()),
    dispose() {
      closed = true;
      dispose.forEach((fn) => fn());
    },
  };
}
