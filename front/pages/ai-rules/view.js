import { bindFold, entryFolds } from '../../shared/fold.js';

export const statuses = {
  pending: '送信中または結果不明',
  success: '成功',
  invalid: '応答形式または内容を確認できません',
  unknown: '結果不明',
  failed: '送信失敗',
};

// DOM の描画と入力の読み取りだけを担当する。案件・世代の照合は呼び出し側で行う。
export function createView(document) {
  const $ = (id) => document.getElementById(id);

  for (const name of ['rules', 'targets', 'history'])
    if ($(name + '-fold')) bindFold($(name + '-fold'), 'ai-rules-' + name);
  const entryFold = entryFolds();
  // 閉じていても件数と注意が必要な状態を見出しに残す。
  function heading(name, count, note = '') {
    const put = (key, text) => {
      if ($(name + '-' + key)) $(name + '-' + key).textContent = text;
    };
    put('count', count);
    put('note', note);
  }
  function countTargets() {
    const boxes = Array.from($('targets').querySelectorAll('input'));
    heading('targets', boxes.filter((box) => box.checked).length + ' / ' + boxes.length + '件を選択');
  }

  function options(id, items) {
    const previous = $(id).value;
    $(id).replaceChildren(
      ...items.map((item) => {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = item.title;
        if (item.planId) option.dataset.planId = item.planId;
        return option;
      }),
    );
    if (items.some((item) => item.id === previous)) $(id).value = previous;
  }

  function renderDraft(input, projectId, attachments) {
    const bytes = (value) => new globalThis.Blob([JSON.stringify(value)]).size;
    const size = bytes({ ...input, projectId });
    const limit = 1048576 + (input.id ? bytes({ id: input.id }) - 1 : 0);
    $('size').textContent =
      '保存用 JSON 全体 ' +
      size.toLocaleString('ja-JP') +
      ' バイト / 上限 ' +
      limit.toLocaleString('ja-JP') +
      ' バイト（1 MiB、更新時のみ ID 欄の増分を加算）。旧サーバーでは 4,096 バイトまでです。' +
      (size > limit ? '。本文を短くしてください。' : '');
    const target = $('markdown');
    target.replaceChildren();
    if (!$('render').open) return;
    if (attachments) {
      try {
        attachments.renderMarkdown(target, input.text);
        return;
      } catch {
        /* 原文に戻す */
      }
    }
    target.textContent = 'Markdown 表示を利用できないため原文を表示します。\n' + input.text;
  }

  function renderTargets(draft, targets, codexReady) {
    $('external').disabled = draft?.ai !== 'Claude' && !(draft?.ai === 'Codex' && codexReady);
    if (draft?.ai === 'Codex' && !codexReady)
      $('delivery').textContent =
        '直接送信には AI接続設定 でログインし、指示を再確認してください。';
    if (draft) $('deliver').textContent = draft.ai + ' に送信';
    $('targets').replaceChildren();
    countTargets();
    if ($('external').disabled) return;
    const { allowedPaths, deniedPaths } = draft.policy;
    const key = (s) => s.normalize('NFC').toLowerCase();
    const match = (path, p) => (p.endsWith('/') ? path.startsWith(p) : path === p);
    for (const path of new Set(targets?.[draft.taskId] ?? [])) {
      if (
        !allowedPaths.some((p) => match(path, p)) ||
        deniedPaths.some((p) => match(key(path), key(p)))
      )
        continue;
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = path;
      label.append(box, path);
      $('targets').append(label);
    }
    countTargets();
    $('prepare').disabled = !$('targets').childElementCount;
    if ($('prepare').disabled)
      $('delivery').textContent =
        '対象がありません。実装支援で影響を分析し、再読込して許可範囲を確認してください。';
  }

  function showResult(details, row) {
    const info = document.createElement('p');
    info.textContent = [
      statuses[row.status],
      row.endpoint,
      row.model,
      row.resultId,
      row.analysisId,
      row.targetVersion,
      ...row.targetPaths,
      ...row.changeIds,
    ].join(' · ');
    details.append(info);
    if (row.status === 'success') {
      const result = document.createElement('textarea');
      result.readOnly = true;
      result.rows = 9;
      result.setAttribute('aria-label', '未検証の生成結果 ' + row.resultId);
      result.value = row.text;
      details.append(result);
    }
  }

  function renderHistory(list, result) {
    list.textContent = 'このタスクの記録はありません。';
    const unsure = (result.results ?? []).filter((row) => row.status !== 'success').length;
    heading(
      'history',
      result.instructions.length + '件',
      [
        unsure && '成功以外の結果 ' + unsure + '件',
        result.hiddenCount && '非表示 ' + result.hiddenCount + '件',
      ]
        .filter(Boolean)
        .join('・'),
    );
    if (result.instructions.length)
      list.replaceChildren(
        ...result.instructions.toReversed().map((item) => {
          const details = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent =
            new Date(item.createdAt).toLocaleString('ja-JP') + ' · ' + item.ai + ' · ' + item.id;
          const text = document.createElement('textarea');
          text.readOnly = true;
          text.rows = 8;
          text.setAttribute('aria-label', '記録した指示 ' + item.id);
          text.value = item.instruction;
          details.append(summary, text);
          const row = result.results?.find((r) => r.instructionId === item.id);
          if (row) {
            summary.textContent += ' · ' + statuses[row.status];
            showResult(details, row);
          }
          return entryFold(details, item.id);
        }),
      );
    if (result.hiddenCount) {
      if (!result.instructions.length) list.replaceChildren();
      const warning = document.createElement('p');
      warning.textContent =
        '本文またはパスの安全性を確認できない指示と関連する結果を非表示にしました（指示 ' +
        result.hiddenCount +
        ' 件）。保存内容は変更していません。';
      list.append(warning);
    }
  }

  const selectedRules = () =>
    Array.from($('rules').querySelectorAll(':checked'), (box) => box.value);

  const sources = {
    manual: '手動で変更',
    task: 'タスクの初期値',
    project: '案件の初期値',
    none: '初期値は未指定',
  };

  function renderRules(task, rules, manual) {
    const source = manual.has(task?.id) ? 'manual' : (task?.ruleSource ?? 'none');
    const selected = manual.get(task?.id) ?? task?.ruleIds ?? [];
    $('rules').replaceChildren();
    for (const rule of rules) {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = rule.id;
      box.checked = Array.isArray(selected) && selected.includes(rule.id);
      label.append(box, rule.title);
      $('rules').append(label);
    }
    describeRules(task, source, selected);
  }

  function describeRules(task, source, selected) {
    heading(
      'rules',
      selectedRules().length + ' / ' + $('rules').querySelectorAll('input').length + '件を選択',
    );
    const missing = !Array.isArray(selected) || selected.length !== selectedRules().length;
    $('reason').textContent =
      sources[source] +
      '。' +
      (missing
        ? '利用できない規約があります。選び直してください。'
        : selected.length
          ? selected.length + ' 件を適用します。'
          : '適用なし。規約を選択してください。');
    $('resetRules').disabled = source !== 'manual';
    $('storeRules').hidden = $('inheritRules').hidden = $('ruleHelp').hidden = !task?.canSetRules;
    $('storeRules').disabled = missing;
    $('inheritRules').disabled = task?.ruleSource !== 'task';
  }

  return {
    options,
    renderDraft,
    renderTargets,
    countTargets,
    heading,
    renderHistory,
    selectedRules,
    renderRules,
    describeRules,
  };
}
