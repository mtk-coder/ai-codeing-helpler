import { signedText, signerNote } from './signoff.js';

// 同じ容器を別の会話で再利用するときも、前の非同期処理を破棄する。
const mounts = new WeakMap();
const present = (value) => typeof value === 'string' && value.trim().length > 0;
function check(ok) {
  if (!ok) throw new Error('対象または変更内容を照合できません。');
}
function one(rows, id) {
  const matches = rows.filter((row) => row.id === id);
  check(present(id) && matches.length === 1);
  return matches[0];
}
async function hash(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

// #51 の describe と同じヘッダー＋hunk で ID を照合。表示用の加工は照合後に行う。
async function groups(change) {
  const { patch, blocks, checklist } = change;
  check(
    (await hash(patch)) === change.digest &&
      blocks.length &&
      new Set(blocks.map((b) => b.id)).size === blocks.length,
  );
  let index = 0;
  const files = [];
  for (const section of patch.split(/(?=^diff --git )/m)) {
    const [header, ...parts] = section.split(/(?=^@@ -)/m);
    const file = header.split('\n')[0];
    // 許可した新規ファイルは全体を1ブロックとして扱う。サーバーと同じく部分選択はできない。
    const creating = header.split('\n')[1] === 'new file mode 100644';
    const path = creating
      ? change.newPaths?.find((name) => file === 'diff --git a/' + name + ' b/' + name)
      : header.match(/^--- a\/(.+?)\t?\n/m)?.[1];
    check(
      present(path) &&
        (!creating || (parts.length === 1 && header.includes('\n--- /dev/null\n'))) &&
        file === 'diff --git a/' + path + ' b/' + path &&
        header.replace(/\t\n$/, '\n').endsWith('+++ b/' + path + '\n') &&
        parts.length,
    );
    const edits = [];
    for (const part of parts) {
      const block = blocks[index++];
      const range = part.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
      check(
        range &&
          block?.range === (creating ? 'ファイル全体' : range[0]) &&
          block.file === file &&
          present(block.reason) &&
          block.id === (await hash(header + part)),
      );
      const item = one(checklist.items, block.itemId);
      const [, ...lines] = part.split('\n');
      check(lines.pop() === '' && lines.some((line) => /^[+-]/.test(line)));
      const before = [],
        after = [];
      let side;
      for (const line of lines) {
        if (line === '\\ No newline at end of file') {
          if (side !== '+') before.push(line);
          if (side !== '-') after.push(line);
          continue;
        }
        check(/^[ +-]/.test(line));
        side = line[0];
        if (side !== '+') before.push(line);
        if (side !== '-') after.push(line);
      }
      const size = (rows) => rows.filter((row) => !row.startsWith('\\')).length;
      check(size(before) === Number(range[1] ?? 1) && size(after) === Number(range[2] ?? 1));
      edits.push({ block, item, before, after });
    }
    files.push({ path, edits, creating });
  }
  check(index === blocks.length);
  return files;
}

export function mountChatApproval(
  container,
  { projectId, taskId, instructionId, resultId, analysisId, api, onChange },
) {
  mounts.get(container)?.();
  const doc = container.ownerDocument;
  const controller = new AbortController();
  const { signal } = controller;
  let version = 0;
  function dispose() {
    if (signal.aborted) return;
    doc.removeEventListener('ach:project-state', projectChanged);
    controller.abort();
    mounts.delete(container);
    container.replaceChildren();
  }
  // 同じ案件の再確認では選択を残す。取込・承認の直前に read() で最新の版と照合する。
  function projectChanged() {
    const { projectState, activeProjectId } = doc.getElementById('app-nav')?.dataset ?? {};
    if (projectState === 'loading' || (projectState === 'ready' && activeProjectId === projectId))
      return;
    dispose();
  }
  mounts.set(container, dispose);
  doc.addEventListener('ach:project-state', projectChanged);
  function el(tag, text) {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  }
  // 分岐元ごとに矢印をまとめる。循環を含むフローでも各ノードを一度だけ展開する。
  function flow(title, graph) {
    const figure = el('figure');
    figure.append(el('figcaption', title + '（強調は変更箇所）'));
    const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
    function caption(id) {
      const node = nodes.get(id);
      return el(node.changed ? 'mark' : 'span', (node.changed ? '変更 ' : '') + node.label);
    }
    const table = el('table');
    for (const node of nodes.values()) {
      const edges = graph.edges.filter((edge) => edge.from === node.id);
      const row = el('tr'),
        from = el('th'),
        paths = el('td');
      from.scope = 'row';
      from.append(caption(node.id));
      if (!edges.length) paths.append('→ 終了');
      for (const edge of edges) {
        const branch = el('div');
        if (edges.length > 1) branch.append(el('strong', '分岐 ' + edge.label));
        else branch.append(edge.label);
        branch.append(' → ', caption(edge.to));
        paths.append(branch);
      }
      row.append(from, paths);
      table.append(row);
    }
    figure.append(table);
    return figure;
  }
  function evidence(block) {
    const { functionName, references, impact, tests, beforeFlow, afterFlow } = block.chat;
    const details = el('details');
    details.className = 'fold';
    const creating = block.range === 'ファイル全体';
    const [, oldStart, oldCount = '1', newStart, newCount = '1'] =
      block.range.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/) ?? [];
    const span = (start, count) =>
      Number(count)
        ? start + '〜' + (Number(start) + Number(count) - 1) + ' 行'
        : start + ' 行の後（0 行）';
    details.append(
      el(
        'summary',
        functionName +
          (creating
            ? ' ／ 新規作成'
            : ' ／ 旧 ' + span(oldStart, oldCount) + ' → 新 ' + span(newStart, newCount)) +
          ' ／ 根拠とフロー',
      ),
    );
    const kinds = { spec: '仕様', design: '設計', viewpoint: '観点', rule: '規約' };
    for (const ref of references) {
      details.append(
        el('strong', kinds[ref.kind] + ' ' + ref.sourceId + ' · ' + ref.location),
        el('p', ref.excerpt),
      );
    }
    details.append(el('p', '影響 ' + impact), el('strong', '確認テスト'));
    const list = el('ul');
    for (const test of tests) list.append(el('li', test));
    details.append(list, flow('変更前', beforeFlow), flow('変更後', afterFlow));
    return details;
  }
  async function read() {
    check([projectId, taskId, instructionId, resultId, analysisId].every(present));
    const [data, state, projects] = await Promise.all(
      ['/api/implementation', '/api/state', '/api/projects'].map((path) => api(path, { signal })),
    );
    check(data.projectId === projectId && projects.activeProjectId === projectId);
    const task = one(data.tasks, taskId);
    const results = data.aiResults.filter((row) => row.resultId === resultId);
    check(
      results.length === 1 &&
        results[0].taskId === taskId &&
        results[0].instructionId === instructionId &&
        results[0].analysisId === analysisId,
    );
    const proposals = data.changes.filter((c) => c.taskId === taskId);
    const matches = data.changes.filter((c) => c.resultId === resultId);
    const [change] = matches;
    check(
      matches.length <= 1 &&
        (!change ||
          (change.taskId === taskId &&
            change.instructionId === instructionId &&
            change.impact.id === analysisId &&
            present(change.id))),
    );
    const impact = data.impacts[taskId];
    const { gitRoot: root, selectionRevision } = data;
    const gitRoot =
      state.activeProjectId === projectId &&
      Number.isSafeInteger(selectionRevision) &&
      selectionRevision >= 0 &&
      state.gitRoot === root &&
      present(root) &&
      projects.gitRoot === root &&
      impact?.root === root &&
      (!change || change.impact.root === root)
        ? root
        : null;
    const lists = data.checklists.filter(
      (c) => c.purpose === 'implementation' && !c.deleted && !c.deletedAt && c.items.length,
    );
    const signoffs = data.signoffs?.[change?.id];
    const model = { task, results, impact, proposals, change, gitRoot, selectionRevision, lists };
    // 表示名を変えただけでは、承認の対象が変わったとみなさない。
    return { ...model, signoffs, signer: () => data.signer };
  }
  function retry(message) {
    const button = el('button', '最新の状態を再取得');
    const current = version;
    button.onclick = () => {
      if (!signal.aborted && current === version) load();
    };
    container.replaceChildren(el('p', message), button);
  }
  async function load(message = '', rejected) {
    const current = ++version;
    const live = () => !signal.aborted && version === current;
    container.replaceChildren(el('p', '保存結果と対象 Git を確認中…'));
    try {
      const model = await read();
      if (!live()) return;
      const { task, impact, proposals, change, gitRoot, lists, signoffs } = model;
      const panel = el('section');
      if (message) panel.append(el('p', message));
      panel.append(
        el('h3', '変更の確認'),
        el('p', 'AI 結果 ' + resultId),
        el(
          'p',
          gitRoot ? '対象 Git ' + gitRoot : '案件と Git ルートを照合できないため承認できません。',
        ),
      );
      container.replaceChildren(panel);
      async function submit(action, fields, kept) {
        if (!live()) return;
        const request = ++version;
        const active = () => !signal.aborted && request === version;
        container.replaceChildren(el('p', '対象を再確認中…'));
        try {
          const fresh = await read();
          if (!active()) return;
          if (JSON.stringify(fresh) !== JSON.stringify(model)) {
            retry('対象や変更案が更新されました。選択を解除しました。');
            return;
          }
          const updated = await api('/api/implementation/' + action, {
            method: 'POST',
            signal,
            body: { projectId, taskId, ...fields },
          });
          if (!active()) return;
          check(
            updated.resultId === resultId &&
              present(updated.id) &&
              (!change || updated.id === change.id),
          );
          // 却下の記録では変更案が変わらないため、会話全体は読み直さない。
          if (action === 'reject') return load('', kept);
          onChange?.({ resultId, changeId: updated.id });
          if (active()) load();
        } catch (error) {
          // 何も適用していない。選択を残し、次の操作でも最新の状態と照合し直す。
          if (active() && error?.unsettled) {
            version = current;
            const stop = el('p', error.message);
            stop.className = 'unsettled';
            stop.setAttribute('role', 'alert');
            panel.querySelector('.unsettled')?.remove();
            panel.prepend(stop);
            container.replaceChildren(panel);
            stop.tabIndex = -1;
            stop.focus();
            stop.scrollIntoView?.({ block: 'nearest' });
            return;
          }
          if (
            active() &&
            error?.status === 409 &&
            error.message?.startsWith('選択範囲の動作試験で反映を停止しました。')
          ) {
            load(error.message + ' 関連ブロックを一緒に選択するか、候補を修正してください。');
            return;
          }
          if (active())
            load(
              '処理結果を確認できません。履歴と Git 状態を確認し、案件・候補・資料と指示の版を再照合してください。',
            );
        }
      }
      if (change) {
        panel.append(el('p', '変更案 ' + change.id + ' ／ ' + change.checklist.title));
        if (change.chatCandidate)
          panel.append(
            el(
              'p',
              '比較 ' +
                change.chatCandidate.comparisonId +
                ' ／ 採用候補 ' +
                change.chatCandidate.candidateId,
            ),
          );
        if (change.lastTest)
          panel.append(el('p', '直近の選択で反映を停止　' + change.lastTest.details.join(' / ')));
        for (const row of signoffs?.rejections ?? [])
          panel.append(
            el(
              'p',
              '却下の記録 ' + signedText(row) + (row.digest === change.digest ? '' : '（以前の内容）'),
            ),
          );
        for (const [i, approval] of change.approvals.entries()) {
          const signed = signoffs?.approvals[i] ?? { at: approval.appliedAt };
          panel.append(el('h4', '承認・適用済み ' + signedText(signed)));
          if (approval.testReceipt)
            panel.append(
              el('p', '選択範囲の動作試験　' + approval.testReceipt.details.join(' / ')),
            );
          if (approval.pendingBlockIds)
            panel.append(
              el(
                'p',
                '承認時の選択 ' +
                  approval.blocks.length +
                  ' 件 ／ 保留 ' +
                  approval.pendingBlockIds.length +
                  ' 件 ／ 反映 ' +
                  approval.blocks.length +
                  ' 件',
              ),
            );
          for (const b of approval.blocks) {
            panel.append(el('p', b.file + ' ' + b.range + ' ' + b.reason));
            if (b.chat) panel.append(evidence(b));
          }
        }
        if (change.status !== 'proposed') {
          panel.append(
            el('p', change.status === 'applied' ? 'すべて適用済み' : 'この提案は承認対象外です。'),
          );
          return;
        }
      }
      if (
        impact?.id !== analysisId ||
        impact.stepId !== task.stepId ||
        (change &&
          (change.stepId !== task.stepId ||
            change.planId !== task.planId ||
            proposals.filter((c) => c.status === 'proposed').length !== 1))
      ) {
        panel.append(el('p', '分析または工程・提案が変わりました。最新の結果を確認してください。'));
        return;
      }
      if (!change) {
        if (!lists.length) {
          panel.append(el('p', '項目のある実装観点表を登録してください。'));
          return;
        }
        const list = el('select'),
          item = el('select');
        const fill = (select, rows, key) =>
          select.replaceChildren(
            ...rows.map((row) => {
              const option = el('option', row[key]);
              option.value = row.id;
              return option;
            }),
          );
        fill(list, lists, 'title');
        list.onchange = () => fill(item, one(lists, list.value).items, 'text');
        list.onchange();
        for (const [name, input] of [
          ['実装観点表', list],
          ['実装観点', item],
        ]) {
          const label = el('label', name);
          label.append(input);
          panel.append(label);
        }
        if (proposals.some((c) => c.status === 'proposed'))
          panel.append(el('p', '取り込むと同じタスクの旧提案は承認対象外になります。'));
        const button = el('button', 'この結果を変更案に取り込む');
        button.onclick = () =>
          submit('propose', {
            instructionId,
            resultId,
            checklistId: list.value,
            itemId: item.value,
          });
        panel.append(button);
        return;
      }
      const files = await groups(change);
      if (!live()) return;
      const allowed =
        gitRoot &&
        !task.blockedBy.length &&
        !change.blockedReason &&
        (!resultId.startsWith('RESULT-CHAT-') || change.chatCandidate) &&
        (!change.chatCandidate || change.blocks.every((b) => b.chat)) &&
        JSON.stringify(lists.find((c) => c.id === change.checklistId)) ===
          JSON.stringify(change.checklist);
      if (change.blockedReason) panel.append(el('p', change.blockedReason));
      if (!allowed)
        panel.append(
          el('p', '承認保留中です。対象 Git、先行作業、観点表と規約を確認してください。'),
        );
      const count = el('p'),
        button = el('button', '選択分を承認して反映');
      count.setAttribute('aria-live', 'polite');
      // 却下の記録では変更案が変わらないため、選んだブロックも残す。
      const selected = new Set(
        allowed && rejected?.digest === change.digest
          ? change.blocks.map((b) => b.id).filter((id) => rejected.selected.has(id))
          : [],
      );
      function update() {
        count.textContent =
          '保留 ' + change.blocks.length + ' ブロック中 ' + selected.size + ' 件を選択';
        button.disabled = !allowed || !selected.size;
      }
      for (const { path, edits, creating } of files) {
        panel.append(el('h4', (creating ? '新規ファイル ' : '') + path));
        for (const { block, item, before, after } of edits) {
          const box = el('fieldset'),
            label = el('label'),
            input = el('input');
          input.type = 'checkbox';
          input.disabled = !allowed;
          input.checked = selected.has(block.id);
          input.autocomplete = 'off';
          input.onchange = () => {
            if (!live()) return;
            if (input.checked) selected.add(block.id);
            else selected.delete(block.id);
            update();
          };
          label.append(input, ' この変更を選択');
          box.append(
            el('legend', block.range),
            el('p', '観点 ' + item.text),
            el('p', '変更理由 ' + block.reason),
          );
          for (const [title, lines] of [
            ['変更前（− 削除）', before],
            ['変更後（+ 追加）', after],
          ]) {
            box.append(el('strong', title), el('pre', lines.join('\n') || '（なし）'));
          }
          if (block.chat) box.append(evidence(block));
          box.append(label);
          panel.append(box);
        }
      }
      update();
      button.onclick = () => {
        if (allowed && selected.size)
          submit('apply', {
            changeId: change.id,
            digest: change.digest,
            approved: true,
            blockIds: [...selected],
            gitRoot,
            selectionRevision: model.selectionRevision,
          });
      };
      const effect = el('p', '承認すると作業ファイルとステージに反映します。');
      effect.id = 'chat-approval-effect';
      button.setAttribute('aria-describedby', effect.id);
      panel.append(count, effect, signerNote(doc, model.signer()), button);
      // 採用しないと判断したことだけを残す。変更案は残るため、後から承認もできる。
      const state = el('p');
      state.tabIndex = -1;
      panel.append(el('h4', '採用しない場合'), state);
      const last = signoffs?.rejections[0];
      if (last && last.digest === change.digest) {
        state.textContent =
          (rejected ? '却下として記録しました。' : 'この内容は却下として記録済みです。') +
          '変更案は残るため、後から承認もできます。';
        if (rejected) state.focus();
      } else {
        state.textContent =
          '却下した日時と名前だけを記録します。変更案とファイルは変わらず、後から承認もできます。';
        const reject = el('button', '却下として記録');
        reject.onclick = () =>
          submit(
            'reject',
            {
              changeId: change.id,
              digest: change.digest,
              selectionRevision: model.selectionRevision,
            },
            { digest: change.digest, selected },
          );
        panel.append(reject);
      }
    } catch {
      if (live()) retry('保存結果、差分と変更理由の対応、または案件を確認できません。');
    }
  }
  load();
  return dispose;
}
