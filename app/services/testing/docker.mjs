import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { digest } from '../../core/patch.mjs';
import { checkPublic } from '../../integrations/claude.mjs';

const windows = process.platform === 'win32';
const executable = windows
  ? join(process.env.ProgramFiles, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe')
  : '/usr/bin/docker';
const socket = windows ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
// 利用者の Docker 設定（特に自動注入される認証付きプロキシ）を読み込ませない。
const emptyConfig = join(tmpdir(), 'ach-docker-' + randomUUID());
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) =>
    /^(systemroot|windir|programfiles|userprofile|home|temp|tmp)$/i.test(k),
  ),
);

function cli(args, input, timeout = 5000) {
  return spawnSync(executable, ['--config', emptyConfig, '--host', socket, ...args], {
    input,
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 65536,
    windowsHide: true,
    env,
    encoding: 'utf8',
  });
}
const skipped = (reason) => ({ status: 'skipped', details: ['未実施　' + reason] });
function inspect(image) {
  const engine = cli([
    'info',
    '--format',
    '{{.ID}} {{.ServerVersion}} {{.OSType}} {{.Architecture}}',
  ]);
  if (engine.error?.code === 'ENOENT') return skipped('Docker CLI が標準の場所にありません。');
  if (engine.status !== 0 || !engine.stdout.includes(' linux '))
    return skipped('ローカル Docker Linux エンジンに接続できません。');
  const result = cli(['image', 'inspect', '--format', '{{.Id}} {{json .Config.Volumes}}', image]);
  if (result.status !== 0 || !result.stdout.startsWith(image + ' '))
    return skipped('指定イメージがローカルにありません。ID と依存物を確認してください。');
  if (!/ (null|\{\})$/.test(result.stdout.trim()))
    return skipped('VOLUME 付きイメージは使用できません。');
  return { environment: digest(engine.stdout + result.stdout) };
}

const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const stages = ['build', 'analysis', 'test'];
// コンテナ内の固定スクリプトだけが stdin を読み、許可された引数配列を順に実行する。
function script(config, files) {
  // BusyBox の head は後続ファイルまで先読みする。短い読み取りは指定長まで補い、
  // EOF で短いまま成功した場合も含め、全ファイルを実行前に照合する。
  const lines = [
    'set -eu',
    'umask 077',
    'cd /tmp',
    'mkdir project',
    'cd project',
    'unpack() {',
    '  mkdir -p "${1%/*}"',
    '  if [ "$2" -eq 0 ]; then',
    '    : > "$1"',
    '  else',
    '    dd bs="$2" count=1 iflag=fullblock status=none > "$1"',
    '  fi',
    '  sum=$(sha256sum < "$1")',
    '  [ "${sum%% *}" = "$3" ]',
    '}',
  ];
  for (const [file, body] of files) {
    lines.push(`unpack ${quote('./' + file)} ${body.length} ${digest(body)}`);
  }
  lines.push('rest=$(sha256sum)', '[ "${rest%% *}" = "' + digest('') + '" ]');
  lines.push('cd ' + quote('./' + config.cwd));
  stages.forEach((stage, i) => {
    const args = config[stage];
    if (!args.length) return;
    lines.push(
      'command -v ' + quote(args[0]) + ' >/dev/null || exit ' + (40 + i),
      '( exec ' + args.map(quote).join(' ') + ' ) </dev/null || exit ' + (50 + i),
    );
  });
  return lines.join('\n');
}

function execute(config, files, run = cli) {
  const payload = new Map();
  for (const [path, body] of files) {
    if (path.split('/').some((part) => !part || part === '.' || part === '..'))
      return skipped('候補のパスを確認してください。');
    payload.set(path, Buffer.from(body));
  }
  const name = 'ach-' + randomUUID();
  const args = [
    'create',
    '--name',
    name,
    '--pull=never',
    '--network=none',
    '--read-only',
    '--ipc=none',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user=65534:65534',
    '--cpus=1',
    '--memory=512m',
    '--memory-swap=512m',
    '--pids-limit=64',
    '--ulimit=nofile=256:256',
    '--ulimit=core=0:0',
    '--log-driver=none',
    '--tmpfs=/tmp:rw,nosuid,nodev,size=128m,mode=1777',
    '--env=HOME=/tmp',
    '--workdir=/tmp',
    '--interactive',
    '--entrypoint=/bin/sh',
    config.image,
    '-c',
    script(config, payload),
  ];
  let cleanup;
  function start() {
    const created = run(args, undefined, 15000);
    if (created.status !== 0)
      return skipped('隔離環境を作成できません。イメージと資源制限を確認してください。');
    const result = run(
      ['start', '-ai', name],
      Buffer.concat([...payload.values()]),
      config.timeout * 1000,
    );
    if (result.error?.code === 'ETIMEDOUT')
      return skipped('時間切れ（' + config.timeout + '秒）。');
    if (result.error?.code === 'ENOBUFS') return skipped('出力上限 64 KiB 超過。');
    const state = run([
      'inspect',
      '--format',
      '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}',
      name,
    ]);
    if (
      result.error ||
      state.status !== 0 ||
      state.stdout.trim() !== 'exited ' + result.status + ' false'
    )
      return skipped('実行状態を確認できません。メモリー・起動条件を確認してください。');
    const code = result.status;
    if (stages[code - 40])
      return skipped(stages[code - 40] + ' コマンドがイメージ内にありません。');
    if (code !== 0 && !stages[code - 50])
      return skipped('候補展開または作業場所を確認してください。');
    if (
      code !== 0 &&
      /No module named|Cannot find module|ERR_MODULE_NOT_FOUND|Missing script:|command not found/i.test(
        result.stderr,
      )
    )
      return skipped(stages[code - 50] + ' の依存物またはスクリプトが不足しています。');
    const details = [];
    for (const stage of stages) {
      if (!config[stage].length) continue;
      if (stage === stages[code - 50]) {
        details.push(stage + ' 失敗');
        break;
      }
      details.push(stage + ' 合格');
    }
    // 生ログ・ソース・パスを永続化しない。テスト件数だけを許可する。
    for (const line of (result.stdout + '\n' + result.stderr).split(/\r?\n/)) {
      if (
        /^(?:Ran \d{1,6} tests?|# (?:tests|pass|fail) \d{1,6}|\d{1,6} (?:passed|failed))\b/.test(
          line,
        )
      ) {
        const summary = line
          .split(' ')
          .slice(0, line.startsWith('#') || line.startsWith('Ran') ? 3 : 2)
          .join(' ');
        if (/^[a-zA-Z# 0-9]{1,32}$/.test(summary)) {
          checkPublic(summary);
          details.push(summary);
        }
      }
      if (details.length >= 7) break;
    }
    return { status: code === 0 ? 'passed' : 'failed', details };
  }
  let result;
  try {
    result = start();
  } finally {
    cleanup = run(['rm', '--force', '--volumes', name], undefined, 10000);
    if (cleanup.status !== 0) cleanup = run(['rm', '--force', '--volumes', name], undefined, 10000);
  }
  if (cleanup.status !== 0)
    return skipped('削除を確認できません。Docker で ' + name + ' を確認してください。');
  return result;
}
export const docker = { inspect, execute };
