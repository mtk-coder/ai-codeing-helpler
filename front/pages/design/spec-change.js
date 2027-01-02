import { createFold, reveal } from '../../shared/fold.js';

function node(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function button(text, click) {
  const el = node('button', text);
  el.type = 'button';
  el.onclick = click;
  return el;
}

const discarded =
  '分析中に作業案件を確認したため、結果を表示していません。もう一度「影響を分析」を押してください。';

// from は、要再確認の設計書から開いたときの戻り先。変更がある仕様だけを続けて分析する。
export function mountImpact(root, doc, projectId, api, current, from) {
  root.replaceChildren();
  if (doc?.type !== 'SPEC') return;
  const fold = createFold('design-impact', '仕様変更の影響', { heading: 'span', initial: false });
  const panel = fold.element;
  const controls = node('div', '');
  const output = node('div', '');
  output.setAttribute('aria-live', 'polite');
  // 分析中も読み取れるように、操作を止める範囲の外に置く。
  const status = node('p', '');
  status.setAttribute('role', 'status');
  const lock = (on) => {
    controls.inert = output.inert = on;
  };
  const active = () => panel.parentNode === root && current();
  let busy = false;
  async function send(action, data, show, pending) {
    if (!active() || busy) return;
    busy = true;
    lock(true);
    // 選択済みの旧結果を残すと、応答で置き換わるときに選択が黙って消える。
    if (pending) {
      output.replaceChildren();
      fold.count.textContent = fold.note.textContent = '';
      status.textContent = pending;
    }
    // 本文を差し替えたら、見出しに前の分析の件数と注意を残さない。
    const fail = (error) => {
      output.replaceChildren(node('p', error.message));
      fold.count.textContent = '';
      fold.note.textContent = '処理できませんでした';
    };
    let finish;
    try {
      const result = await api('/api/spec-change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, projectId, specId: doc.id, ...data }),
      });
      finish = () => show(result);
    } catch (error) {
      finish = () => fail(error);
    }
    // 操作を止めたまま表示すると読み上げられないため、先に再開する。
    busy = false;
    lock(false);
    const visible = active();
    if (pending) status.textContent = visible ? '' : discarded;
    reveal(status);
    if (!visible) return;
    try {
      finish();
    } catch (error) {
      fail(error);
    }
  }
  function render({ changes, targets, missing, plans, partial, version, selectionRevision }) {
    const changed = createFold('design-impact-lines', '変更した行', { heading: 'strong' });
    changed.count.textContent = changes.length + '行';
    const lines = node('div', '');
    lines.className = 'revision-lines';
    changed.element.append(lines);
    for (const c of changes) {
      const line = node('div', c.side + ' ' + c.line + '行　' + c.text);
      line.dataset.side = c.side;
      lines.append(line);
    }
    output.replaceChildren(changed.element);
    fold.count.textContent = '見直す対象 ' + targets.length + '件';
    fold.note.textContent = [
      missing.length && '未確認 ' + missing.length + '件',
      partial && '差分は一部省略',
    ]
      .filter(Boolean)
      .join('・');
    if (partial) output.append(node('p', '長い差分は変更区間で表示、または一部省略しています。'));
    output.append(
      node(
        'p',
        '確定は仕様との関連が記録されている対象です。修正の要否や試験結果の有効性は個別に確認してください。',
      ),
    );
    for (const kind of missing) output.append(node('p', kind + ' ・ 未確認　対応する証跡なし'));
    const choices = createFold('design-impact-targets', '見直す対象（最大50件）', {
      heading: 'strong',
    });
    const fields = node('fieldset', '');
    fields.setAttribute('aria-label', '見直す対象（最大50件）');
    choices.element.append(fields);
    const selected = new Set();
    const confirm = node('div', '');
    const plan = node('select', '');
    for (const p of plans) {
      const option = node('option', p.title + ' ・ ' + p.id);
      option.value = p.id;
      plan.append(option);
    }
    const preview = button('選択を確認', () => {
      const data = { version, selectionRevision, planId: plan.value, targetIds: [...selected] };
      send('preview', data, (result) => {
        confirm.replaceChildren(
          node('h4', '修正タスクの作成'),
          node('p', projectId + ' ／ ' + doc.id + ' ／ ' + result.plan + ' ・ ' + data.planId),
          ...result.targets.map((t) => node('p', t)),
          button('作成する', () =>
            send(
              'create',
              { ...data, confirmation: result.confirmation, approved: true },
              ({ created }) => {
                output.replaceChildren(
                  node('p', created.length + '件を作成しました。'),
                  ...created.map((id) => node('p', id)),
                );
                fold.count.textContent = '作成済み ' + created.length + '件';
                fold.note.textContent = '';
              },
            ),
          ),
          button('戻る', () => confirm.replaceChildren()),
        );
      });
    });
    function reset() {
      confirm.replaceChildren();
      choices.count.textContent = selected.size + ' / ' + targets.length + '件を選択';
      preview.disabled = !selected.size || selected.size > 50 || !plan.value;
    }
    for (const t of targets) {
      const label = node('label', '');
      const input = node('input', '');
      input.type = 'checkbox';
      input.disabled = !!t.existing || t.certainty === '未確認';
      input.onchange = () => {
        if (input.checked) selected.add(t.id);
        else selected.delete(t.id);
        reset();
      };
      label.append(
        input,
        node('strong', t.kind + ' ・ ' + t.certainty + '　' + t.title),
        node(
          'small',
          [t.id, t.location, t.reason, t.existing && '作成済み ' + t.existing]
            .filter(Boolean)
            .join(' ／ '),
        ),
      );
      fields.append(label);
    }
    if (!targets.length) return;
    reset();
    output.append(choices.element);
    if (!plans.length) {
      output.append(node('p', 'この仕様に関連する計画が必要です。'));
      return;
    }
    const label = node('label', '作成先の計画');
    label.append(plan);
    plan.onchange = reset;
    reset();
    output.append(label, preview, confirm);
  }
  controls.append(
    node('p', '直前と現在の保存本文を比較します。下書きは含みません。分析だけでは変更しません。'),
    button('影響を分析', () => send('analyze', {}, render, '分析しています。')),
  );
  if (from) controls.append(button('設計書に戻る', from.back));
  panel.append(controls, status, output);
  root.append(panel);
  if (!from) return;
  panel.open = true;
  if (from.analyze) send('analyze', {}, render, '分析しています。');
}
