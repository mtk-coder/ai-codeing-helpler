import { api } from '/static/api/client.js';
import { bindFold } from '/static/shared/fold.js';
import { usedText } from '/static/pages/design/versions.js';

const path = '/api/projects/backup';
const byId = (id) => document.getElementById(id);
const folder = byId('backup-folder'),
  choose = byId('backup-choose'),
  check = byId('backup-check'),
  status = byId('backup-status'),
  result = byId('backup-result');
let choice;

export function size(bytes) {
  const units = ['バイト', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  for (; bytes >= 1024 && unit < units.length - 1; unit++) bytes /= 1024;
  return (unit && bytes < 100 ? bytes.toFixed(1) : Math.round(bytes)) + ' ' + units[unit];
}
function describe(list, rows) {
  list.replaceChildren(
    ...rows.flatMap(([name, value]) => {
      const term = document.createElement('dt'),
        detail = document.createElement('dd');
      term.textContent = name;
      detail.textContent = value;
      return [term, detail];
    }),
  );
}
function notes(list, rows) {
  list.replaceChildren(
    ...rows.map((text) => {
      const item = document.createElement('li');
      item.textContent = text;
      return item;
    }),
  );
  list.hidden = !rows.length;
}
const counts = ({ projects, attachments }) => projects + ' 案件、添付 ' + attachments + ' 件';

export function secretNotes({ rows, more, unread, complete }) {
  const list = rows.map(
    ({ project, area, likely, possible }) =>
      '「' +
      project +
      '」の' +
      area +
      '：' +
      [
        likely && 'パスワードや鍵と思われる値 ' + likely + ' か所',
        possible && '確認が必要な記述 ' + possible + ' か所',
      ]
        .filter(Boolean)
        .join('、'),
  );
  if (list.length)
    list.unshift(
      rows.some((row) => row.likely)
        ? '認証情報や鍵と思われる値が控えに含まれます。件数には、写しや以前の版に残る値も含みます。元の記録を直しても、写しや以前の版には残ります。漏れて困る値は、発行元で無効にするか変更してください。'
        : '認証情報について書かれた箇所があります。値が含まれていないか確かめてください。',
    );
  else if (complete) list.push('認証情報や鍵と思われる値は見つかりませんでした。');
  if (more) list.push('ほかに ' + more + ' 種類の記録でも見つかりました。');
  if (!complete)
    list.push('記録が多いため、認証情報の検査は途中までです。残りは調べていません。');
  if (unread) list.push('Excel の添付 ' + unread + ' 件は、認証情報の有無を調べていません。');
  return list;
}
function say(text, state = '') {
  status.textContent = text;
  status.dataset.state = state;
}
function busy(value) {
  for (const control of [
    folder,
    choose,
    byId('backup-create'),
    byId('backup-cancel'),
    ...broken.querySelectorAll('button'),
  ])
    control.disabled = value;
}
async function send(body) {
  return api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
// 押したボタンは処理中に使えなくなるため、終わったら結果か次の操作へ焦点を移す。
async function run(text, action, failed) {
  busy(true);
  result.hidden = true;
  say(text, 'busy');
  status.focus();
  let next = status;
  try {
    next = (await action()) ?? status;
  } catch (error) {
    check.hidden = true;
    say(error.message, 'error');
    await failed?.();
  }
  busy(false);
  next.focus();
  // すでに焦点がある案内では、focus だけでは画面が動かない。確認欄が消えて位置がずれても見せる。
  next.scrollIntoView?.({ block: 'nearest' });
}
// 壊れた過去の版があると控えを作れない。1件ずつ確かめて直すか消し、行き止まりにしない。
const broken = document.createElement('div');
broken.className = 'broken-versions';
broken.hidden = true;
status.after(broken);
const repairs = {
  restore: ['今の本文で直す', '今の資料と同じ内容の版です。今の本文を入れ直します。'],
  renumber: ['番号を直す', (row) => '前後の版の並びから、元の番号は第' + row.to + '版です。その番号に直します。'],
  erase: ['本文を消す', '本文を読めません。番号と日時を残して本文を消します。元に戻せません。'],
  remove: ['この版を消す', '番号を読めず、元の番号も分かりません。この版を一覧からも消します。元に戻せません。'],
};
const repaired = {
  restore: '今の本文で直しました。',
  renumber: '番号を直しました。',
  erase: '壊れた版の本文を消しました。',
  remove: '壊れた版を消しました。',
};
function line(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}
function showBroken(rows) {
  broken.hidden = !rows.length;
  const list = document.createElement('ul');
  broken.replaceChildren(
    line('h3', '壊れた過去の版　' + rows.length + '件'),
    line('p', '今の資料には影響しませんが、残っていると控えを作れません。1件ずつ確かめてください。'),
    list,
  );
  for (const row of rows) {
    const item = document.createElement('li');
    const name = row.odd ? '番号を読めない版' : '第' + row.no + '版';
    const [action, text] = repairs[row.plan];
    const guide =
      (row.previous ? '「仕様変更の影響」と、相談の「仕様変更」で、直前の版と比べられなくなります。' : '') +
      (typeof text === 'function' ? text(row) : text);
    const used = usedText(row.uses);
    const fix = line('button', action);
    fix.type = 'button';
    fix.setAttribute('aria-label', '「' + row.title + '」の' + name + '：' + action);
    fix.onclick = () => {
      const question = '「' + row.title + '」の' + name + '：' + action + '\n' + used + guide;
      if (['erase', 'remove'].includes(row.plan) && !confirm(question)) return;
      run('処理しています…', async () => {
        const { position, no, digest, plan, uses, to, previous } = row;
        const shown = { position, no, digest, plan, uses, to, previous };
        const data = await send({ action: 'mend', approved: true, ...shown });
        showBroken(data.rows);
        say(
          repaired[data.plan] +
            (data.rows.length
              ? '残りは ' + data.rows.length + ' 件です。'
              : '壊れた過去の版はなくなりました。もう一度、控えを作ってください。'),
          'done',
        );
      }, findBroken);
    };
    item.append(
      line(
        'strong',
        (row.projectName ? '案件「' + row.projectName + '」の' : '') + '資料「' + row.title + '」　' + name,
      ),
      ...(used ? [line('p', used, 'attention')] : []),
      line('p', guide),
      fix,
    );
    list.append(item);
  }
}
async function findBroken() {
  try {
    showBroken((await send({ action: 'broken' })).rows);
  } catch {
    // 一覧を読めないときは、先に示した失敗の理由だけを残す。
  }
}
function cancelled() {
  check.hidden = true;
  say('取り消しました。控えは作っていません。');
  return choose;
}

choose.onclick = () =>
  run('フォルダと記録を確認中…', async () => {
    check.hidden = true;
    const data = await send({ action: 'preview', folder: folder.value.trim() });
    if (data.cancelled) return cancelled();
    choice = { folder: data.folder, confirmation: data.confirmation };
    folder.value = data.folder;
    describe(byId('backup-plan'), [
      ['作る場所', data.folder + ' の中の「案件の控え-日時」フォルダ'],
      ['内容', counts(data)],
      [
        '大きさの目安',
        size(data.bytes) + (data.free === null ? '（空きは不明）' : '（空き ' + size(data.free) + '）'),
      ],
    ]);
    notes(byId('backup-notes'), [
      ...(data.inGit
        ? ['Git が管理するフォルダの中です。案件の内容をコミットする恐れがあるため、別の場所を勧めます。']
        : []),
      ...(data.unfinished
        ? [
            '途中で止まった控えが ' +
              data.unfinished +
              ' 件あります。「未完成の控え-」で始まるフォルダは戻すときに使わず、ほかに控えを作成中でなければ消してください。',
          ]
        : []),
      ...secretNotes(data.secrets),
    ]);
    check.hidden = false;
    say('');
    return byId('backup-create');
  });
byId('backup-create').onclick = () =>
  run('作成中です。記録が多いと時間がかかります。この画面とアプリを閉じずに待ってください。', async () => {
    const data = await send({ action: 'create', ...choice });
    check.hidden = true;
    describe(byId('backup-made'), [
      ['日時', new Date(data.createdAt).toLocaleString('ja-JP')],
      ['場所', data.path],
      ['大きさ', size(data.bytes)],
      ['内容', counts(data)],
    ]);
    notes(byId('backup-made-notes'), secretNotes(data.secrets));
    result.hidden = false;
    broken.hidden = true;
    say('控えができました。開いて、壊れていないことを確かめました。', 'done');
  }, findBroken);
byId('backup-cancel').onclick = () =>
  run('取り消し中…', async () => {
    await send({ action: 'cancel' });
    return cancelled();
  });
// 確認した後に場所を書き換えたら、確認からやり直す。
folder.oninput = () => {
  check.hidden = true;
  say('');
};

bindFold(byId('backup-scope'), 'settings-backup-scope');
bindFold(byId('backup-restore'), 'settings-backup-restore', false);
async function load() {
  try {
    const { data, steps } = await api(path);
    byId('backup-data').textContent = data;
    byId('backup-steps').replaceChildren(
      ...steps.map((text) => {
        const item = document.createElement('li');
        item.textContent = text;
        return item;
      }),
    );
    busy(false);
  } catch (error) {
    say(error.message, 'error');
  }
}
load();
