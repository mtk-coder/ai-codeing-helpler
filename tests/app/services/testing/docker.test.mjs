import test from 'node:test';
import assert from 'node:assert/strict';
import { docker } from '../../../../app/services/testing/docker.mjs';

const config = {
  image: process.env.ACH_TEST_PYTHON_IMAGE,
  cwd: '.',
  build: [],
  analysis: [],
  test: ['python3', 'app.py'],
  timeout: 10,
};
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
