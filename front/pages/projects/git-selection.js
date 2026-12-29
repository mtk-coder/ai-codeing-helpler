// 確認中にナビが再取得を始めた場合も、古い候補を破棄する。
export function confirmSelection(message, init) {
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-labelledby', 'git-title');
  const title = document.createElement('h2');
  title.id = 'git-title';
  title.textContent = init ? 'Git 管理を開始しますか？' : 'Git の操作対象を切り替えますか？';
  const detail = document.createElement('p');
  detail.textContent = message;
  const cancel = document.createElement('button');
  cancel.textContent = 'キャンセル';
  cancel.autofocus = true;
  cancel.onclick = () => dialog.close();
  const accept = document.createElement('button');
  accept.textContent = init ? 'Git を初期化して切替' : 'このルートに切替';
  accept.onclick = (event) => {
    if (event.isTrusted) dialog.close('select');
  };
  dialog.append(title, detail, cancel, accept);
  document.body.append(dialog);
  return new Promise((resolve) => {
    const invalidate = () => dialog.close();
    document.addEventListener('ach:project-state', invalidate);
    dialog.onclose = () => {
      document.removeEventListener('ach:project-state', invalidate);
      dialog.remove();
      resolve(dialog.returnValue === 'select');
    };
    dialog.showModal();
  });
}
