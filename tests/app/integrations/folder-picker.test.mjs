import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pickFolder } from '../../../app/integrations/folder-picker.mjs';

// Windows 以外でも、固定のダイアログの内容を確かめられるようにする。
function windowsRoot(t) {
  if (!process.env.SystemRoot) {
    process.env.SystemRoot = 'C:\\Windows';
    t.after(() => delete process.env.SystemRoot);
  }
}

test('Windows の固定ダイアログだけを実行し、取消と不正出力を区別する', async (t) => {
  windowsRoot(t);
  const run = async (shell, args, options) => {
    assert.match(shell, /powershell\.exe$/);
    assert.ok(args.includes('-NoProfile') && args.includes('-STA'));
    assert.equal(options.shell, undefined);
    assert.equal(options.timeout, 120000);
    assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
    return { stdout: '' };
  };
  assert.equal(await pickFolder(undefined, run, 'win32'), null);
  await assert.rejects(pickFolder(undefined, run, 'linux'), /Windows/);
  for (const stdout of ['relative', '\\\\host\\dir', 'C:\\path\nother'])
    await assert.rejects(
      pickFolder(undefined, async () => ({ stdout }), 'win32'),
      /無効/,
    );
});

test('控えの窓だけ、説明を変えて新しいフォルダを作れるようにする', async (t) => {
  windowsRoot(t);
  const script = async (purpose) => {
    let text;
    await pickFolder(purpose, async (shell, args) => {
      text = Buffer.from(args.at(-1), 'base64').toString('utf16le');
      return { stdout: '' };
    }, 'win32');
    return text;
  };
  const usual = await script();
  assert.match(usual, /Description = '登録するフォルダを選択してください'/);
  assert.match(usual, /ShowNewFolderButton = \$false/);
  const backup = await script('backup');
  assert.match(backup, /Description = '控えを置くフォルダを選択してください'/);
  assert.match(backup, /ShowNewFolderButton = \$true/);
});

test(
  '実際の Windows PowerShell で WinForms を初期化し、選択操作を模擬する',
  { skip: process.platform !== 'win32' },
  async () => {
    const result = await pickFolder('backup', (shell, args, options) => {
      const script = Buffer.from(args.pop(), 'base64')
        .toString('utf16le')
        .replace('$dialog.ShowDialog()', '[Windows.Forms.DialogResult]::OK')
        .replace('[Console]::Write($dialog.SelectedPath)', "[Console]::Write('C:\\日本語 空白')");
      assert.doesNotMatch(script, /ShowDialog/);
      args.push(Buffer.from(script, 'utf16le').toString('base64'));
      return promisify(execFile)(shell, args, options);
    });
    assert.equal(result, 'C:\\日本語 空白');
  },
);
