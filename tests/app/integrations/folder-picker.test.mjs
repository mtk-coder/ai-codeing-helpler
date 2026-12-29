import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pickFolder } from '../../../app/integrations/folder-picker.mjs';

test('Windows の固定ダイアログだけを実行し、取消と不正出力を区別する', async (t) => {
  if (!process.env.SystemRoot) {
    process.env.SystemRoot = 'C:\\Windows';
    t.after(() => delete process.env.SystemRoot);
  }
  const run = async (shell, args, options) => {
    assert.match(shell, /powershell\.exe$/);
    assert.ok(args.includes('-NoProfile') && args.includes('-STA'));
    assert.equal(options.shell, undefined);
    assert.equal(options.timeout, 120000);
    assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
    return { stdout: '' };
  };
  assert.equal(await pickFolder(run, 'win32'), null);
  await assert.rejects(pickFolder(run, 'linux'), /Windows/);
  for (const stdout of ['relative', '\\\\host\\dir', 'C:\\path\nother'])
    await assert.rejects(
      pickFolder(async () => ({ stdout }), 'win32'),
      /無効/,
    );
});

test(
  '実際の Windows PowerShell で WinForms を初期化し、選択操作を模擬する',
  { skip: process.platform !== 'win32' },
  async () => {
    const result = await pickFolder((shell, args, options) => {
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
