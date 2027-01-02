import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

// 文言は下の固定の一覧から選ぶ。パスは標準出力からだけ受け取り、スクリプトには埋め込まない。
const dialogs = {
  register: { text: '登録するフォルダを選択してください', create: '$false' },
  backup: { text: '控えを置くフォルダを選択してください', create: '$true' },
};
const script = ({ text, create }) =>
  [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
    'try {',
    "  $dialog.Description = '" + text + "'",
    '  $dialog.ShowNewFolderButton = ' + create,
    '  if ($dialog.ShowDialog() -eq [Windows.Forms.DialogResult]::OK) {',
    '    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '    [Console]::Write($dialog.SelectedPath)',
    '  }',
    '} finally { $dialog.Dispose() }',
  ].join('\n');

export async function pickFolder(
  purpose = 'register',
  run = promisify(execFile),
  platform = process.platform,
) {
  if (platform !== 'win32') throw new Error('Windows でのみ利用できます。');
  const { SystemRoot, TEMP, TMP, USERPROFILE, LOCALAPPDATA, APPDATA } = process.env;
  const shell = join(SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await run(
    shell,
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-EncodedCommand',
      Buffer.from(script(dialogs[purpose]), 'utf16le').toString('base64'),
    ],
    {
      cwd: SystemRoot,
      env: { SystemRoot, TEMP, TMP, USERPROFILE, LOCALAPPDATA, APPDATA },
      windowsHide: true,
      encoding: 'utf8',
      timeout: 120000,
      maxBuffer: 128 * 1024,
    },
  );
  if (!stdout) return null;
  if (!/^[a-z]:[\\/]/i.test(stdout) || /[\r\n\0]/.test(stdout)) throw new Error('無効なパスです。');
  return stdout;
}
