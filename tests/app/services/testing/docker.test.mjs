import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { docker } from '../../../../app/services/testing/docker.mjs';

const config = {
  image: process.env.ACH_TEST_PYTHON_IMAGE,
  cwd: '.',
  build: [],
  analysis: [],
  test: ['python3', 'app.py'],
  timeout: 10,
};
const files = new Map([
  ['a', 'abc'],
  ['空', ''],
  ['子 (1)/日本語.txt', 'あいう\r\n末尾'],
  ['bytes', Buffer.from([0, 255, 128, 10, 0])],
  ...[4095, 4096, 4097, 131071, 131072].map((n) => ['size' + n, Buffer.alloc(n, n % 251)]),
  ['last', '終'],
]);

test('展開先を外れるパスは作成前に拒否', () => {
  for (const path of ['../out', '/out', 'dir/../out', 'dir//out']) {
    const result = docker.execute(config, new Map([[path, 'x']]), () => assert.fail());
    assert.equal(result.status, 'skipped');
  }
});

test(
  '展開スクリプトは欠落・同長の破損・余分な入力で実行を止める',
  {
    skip: process.platform !== 'linux',
  },
  (t) => {
    let script, payload;
    docker.execute({ ...config, test: ['touch', 'ran'] }, files, (args, input) => {
      if (args[0] === 'create') script = args.at(-1).replace('cd /tmp\n', '');
      if (args[0] === 'start') {
        payload = input;
        return { error: { code: 'ETIMEDOUT' } };
      }
      return { status: 0 };
    });
    const corrupt = Buffer.from(payload);
    corrupt[1] ^= 1;
    for (const input of [
      payload,
      payload.subarray(0, -1),
      corrupt,
      Buffer.concat([payload, Buffer.of(1)]),
    ]) {
      const cwd = mkdtempSync(join(tmpdir(), 'ach-unpack-'));
      t.after(() => rmSync(cwd, { recursive: true, force: true }));
      const result = spawnSync('/bin/sh', ['-c', script], { cwd, input });
      assert.equal(result.status === 0, input === payload, String(result.stderr));
      assert.equal(existsSync(join(cwd, 'project/ran')), input === payload);
      if (input === payload)
        for (const [path, body] of files)
          assert.deepEqual(readFileSync(join(cwd, 'project', path)), Buffer.from(body));
    }
  },
);

test(
  '実 Docker の Node で連続したファイルの内容と通信隔離を確認',
  {
    skip: !process.env.ACH_TEST_NODE_IMAGE,
  },
  () => {
    const image = process.env.ACH_TEST_NODE_IMAGE;
    assert.ok(docker.inspect(image).environment);
    const check = [
      "const assert = require('node:assert/strict')",
      "assert.deepEqual(Object.keys(require('node:os').networkInterfaces()).filter(k => k !== 'lo'), [])",
      ...Array.from(
        files,
        ([path, body]) =>
          `assert.deepEqual(require('node:fs').readFileSync(${JSON.stringify(path)}), Buffer.from('${Buffer.from(body).toString('base64')}', 'base64'))`,
      ),
    ].join('\n');
    const result = docker.execute(
      { ...config, image, test: ['node', 'check.cjs'] },
      new Map([...files, ['check.cjs', check]]),
    );
    assert.equal(result.status, 'passed', JSON.stringify(result));
  },
);
test('模擬 CLI はホスト共有を使わず、時間切れ・出力上限で必ず強制削除', () => {
  for (const code of ['ETIMEDOUT', 'ENOBUFS']) {
    const calls = [];
    const result = docker.execute(config, new Map([['app.py', 'fake']]), (args, input) => {
      calls.push(args);
      if (args[0] === 'start') {
        assert.equal(String(input), 'fake');
        return { error: { code } };
      }
      return { status: 0 };
    });
    assert.equal(result.status, 'skipped');
    for (const option of [
      '--read-only',
      '--network=none',
      '--cap-drop=ALL',
      '--user=65534:65534',
      '--pull=never',
      '--pids-limit=64',
      '--memory=512m',
      '--cpus=1',
    ])
      assert.ok(calls[0].includes(option));
    assert.deepEqual(calls.at(-1), ['rm', '--force', '--volumes', calls[0][2]]);
  }
});
test('実 Docker で権限・隔離・失敗・時間切れ・イメージ不足を確認', { skip: !config.image }, () => {
  const run = (source, timeout = 10) =>
    docker.execute({ ...config, timeout }, new Map([['app.py', source]]));
  assert.ok(docker.inspect(config.image).environment);
  assert.equal(docker.inspect('sha256:' + '0'.repeat(64)).status, 'skipped');
  const result = run(
    'import os,socket\nassert os.getuid()==65534 and not os.access("/",os.W_OK)\nassert len(socket.if_nameindex())<=1 and not os.path.exists("/var/run/docker.sock")\nprint("secret=private")',
  );
  assert.equal(result.status, 'passed', JSON.stringify(result));
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.equal(run('raise ValueError()').status, 'failed');
  assert.match(run('import time;time.sleep(30)', 2).details.join(''), /時間切れ/);
});
