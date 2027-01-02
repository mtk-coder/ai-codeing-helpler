// 確認・承認の記録に付く日時と名前の表示。名前は自己申告のため、本人確認の結果のように見せない。
function time(at) {
  const date = new Date(typeof at === 'string' ? at : NaN);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString('ja-JP');
}
// 名前を入れずに操作した記録と、名前を残す前の記録を区別し、推測で埋めない。
function named(row) {
  if (typeof row?.name === 'string') return '名前 ' + row.name;
  return row?.name === null ? '名前なし' : null;
}

export function signedText(row) {
  const at = time(row?.at);
  const name = named(row);
  if (!at && !name) return '日時・名前の記録なし';
  return (at ?? '日時の記録なし') + ' ・ ' + (name ?? '名前の記録なし');
}

// 操作する場所の近くに、どの名前で記録するかと変更先を示す。
export function signerNote(doc, name) {
  const note = doc.createElement('p');
  note.className = 'signer';
  const link = doc.createElement('a');
  link.href = '/settings?view=profile' + doc.defaultView.location.hash;
  link.textContent = name ? '表示名を変える' : '表示名を設定する';
  note.append(
    name
      ? '「' + name + '」の名前で記録します（自己申告の表示名です。本人確認はしていません）。'
      : '名前なしで記録します。',
    link,
  );
  return note;
}

// 過去の記録を、項目ごとに新しい順で閉じて示す。
export function signedList(doc, title, lines) {
  const details = doc.createElement('details');
  details.className = 'fold';
  const summary = doc.createElement('summary');
  summary.textContent = title + ' ' + lines.length + '件';
  const list = doc.createElement('ul');
  for (const line of lines) {
    const item = doc.createElement('li');
    item.textContent = line;
    list.append(item);
  }
  details.append(summary, list);
  return details;
}
