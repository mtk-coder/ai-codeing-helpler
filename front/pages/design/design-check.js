import { el } from '/static/utils/dom.js';
import { signedList, signedText, signerNote } from '/static/shared/signoff.js';

export const badges = { stale: '要再確認', unrecorded: '版の記録なし' };
const states = { ...badges, ok: '確認済み' };
const guides = {
  stale:
    '設計書を確認した後に、仕様書の本文が変わりました。変更内容を見て、必要なら設計書を直して保存してください。見直しが終わったら、下のボタンで確認済みに戻します。',
  unrecorded:
    'どの版の仕様書で確認したか記録がありません。現在の仕様書に合っているかを見て、合っていれば下のボタンで記録してください。',
  ok: '現在の仕様書で確認した記録があります。仕様書の本文が変わると「要再確認」になります。',
};

function button(text, click, className) {
  const node = el('button', text, className);
  node.type = 'button';
  node.onclick = click;
  return node;
}

// 設計書が、どの版の仕様書で確認されたかを示す。判断と記録は利用者が行い、保存だけでは戻さない。
export function mountDesignCheck(root, check, { openSpec, confirm, signer }) {
  root.replaceChildren();
  if (!check || check.state === 'none') return;
  const status = el('p');
  status.setAttribute('role', 'status');
  status.tabIndex = -1;
  const heading = el('h3', '仕様書との確認　');
  const state = el('span', states[check.state], 'check-state');
  state.dataset.state = check.state;
  heading.append(state);
  const list = el('ul');
  for (const spec of check.specs) {
    const row = el('li');
    const known = spec.checkedAt || ['stale', 'ok'].includes(spec.state);
    const signed = known && signedText({ at: spec.checkedAt, name: spec.checkedBy });
    row.append(
      el('strong', spec.title),
      el(
        'small',
        [states[spec.state], signed && '前回の確認 ' + signed, spec.id].filter(Boolean).join(' ・ '),
      ),
    );
    const { confirmed } = spec;
    if (confirmed?.kept)
      row.append(
        el(
          'p',
          '第' +
            confirmed.no +
            '版の仕様書で確認しました。「変更内容を見る」で、その版から現在までの変更をすべて見られます。',
        ),
      );
    else if (spec.missed)
      row.append(
        el(
          'p',
          '確認した後に仕様書が2回以上変わっていますが、確認した版の本文は残っていません。差分に出るのは直前の変更だけのため、仕様書の本文全体も確かめてください。',
        ),
      );
    if (spec.state !== 'ok')
      row.append(
        button(spec.changed || confirmed?.kept ? '変更内容を見る' : '仕様書を開く', () =>
          openSpec(spec),
        ),
      );
    list.append(row);
  }
  root.append(heading, el('p', guides[check.state]), list);
  if (check.history?.length)
    root.append(
      signedList(
        document,
        'これまでの確認',
        check.history.map((row) => signedText(row) + '：' + (row.specs.join('、') || '仕様書の記録なし')),
      ),
    );
  if (check.state !== 'ok')
    root.append(
      signerNote(document, signer),
      button(
        check.state === 'stale' ? '見直して確認済みにする' : '現在の版で確認済みにする',
        () => confirm(check),
        'primary',
      ),
    );
  root.append(status);
}

// 結果は操作したボタンの隣に示し、読み上げでも分かるように移動する。
export function tell(root, text) {
  const status = root.querySelector('[role=status]');
  if (!status) return;
  status.textContent = text;
  status.focus();
}
