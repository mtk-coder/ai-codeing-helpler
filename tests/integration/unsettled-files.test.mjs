import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { answer as edit } from '../helpers/ai-provider.mjs';
import { chat, generated, propose, start } from '../helpers/implementation-context.mjs';
import { git, launch, patch, planFile, run, setup } from '../helpers/review.mjs';

const secret = '本文は表示しない';
const settings = '.claude/settings.json';
const general = /^(?:作業対象・影響分析・規約・対象ファイルの版を確認|対象リポジトリが計画開始時)/;
function put(root, path, text = secret + '\n') {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
const commit = (root, ...paths) => {
  git(root, 'add', '-f', '--', ...paths);
  git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'work');
};
const states = {
  untracked: (root) => put(root, settings),
  edited(root) {
    put(root, settings, 'first\n');
    commit(root, settings);
    put(root, settings);
  },
  tracked(root) {
    put(root, settings);
    commit(root, settings);
  },
  ignored(root) {
    put(root, '.gitignore', '.claude/\n');
    commit(root, '.gitignore');
    put(root, settings);
  },
  staged(root) {
    put(root, settings);
    git(root, 'add', '--', settings);
  },
};
const guides = {
  untracked: /Git に未登録（1 件）\n・「\.claude\/settings\.json」\n[\s\S]*除外に加えて/,
  edited: /編集後に未ステージ（1 件）\n・「\.claude\/settings\.json」\n[\s\S]*元に戻/,
};
const selected = { targetPaths: ['note.txt'] };
const whole = {
  targetScope: 'all',
  policy: { allowedPaths: [], deniedPaths: [], maxFiles: 25, maxLines: 20 },
};
const preview = (app, extra) => app.call(chat, { ...app.body(extra), action: 'preview' });
const analyze = (app, extra) =>
  app.impact(extra.targetScope ? { scope: 'all' } : { targets: [{ file: 'note.txt' }] });
async function generate(app, extra) {
  const { comparisonId } = await app.send(extra, propose('note.txt'));
  return app.send(
    { ...extra, comparisonId, candidateId: 'C1' },
    generated(['note.txt', edit.patch]),
  );
}
const stored = (app) => JSON.stringify(app.project().aiResults ?? []);

for (const [name, prepare] of Object.entries(states))
  for (const [scope, extra] of Object.entries({ whole, selected }))
    test(`${name} の .claude で、${scope} の分析と送信確認が同じ原因を案内する`, async (t) => {
      const app = await start(t, prepare);
      const report = await analyze(app, extra);
      const result = await preview(app, extra);
      if (!guides[name]) {
        assert.equal(report.caution, undefined);
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return;
      }
      assert.match(report.caution, /^分析は保存しました/);
      assert.match(report.caution, guides[name]);
      assert.equal(result.status, 409);
      assert.equal(result.body.unsettled, true);
      assert.match(result.body.error, guides[name]);
      assert.ok(!(report.caution + result.body.error).includes(secret));
      // 注意は画面への応答だけに含め、分析の記録と送信には残さない。
      assert.equal(app.project().impacts['TASK-a'].caution, undefined);
      assert.equal(app.sent.length, 0);
    });

test('取込と承認も同じ案内で止まり、自分用の除外だけで同じ変更案を続けられる', async (t) => {
  const app = await start(t);
  await analyze(app, selected);
  const { resultId } = await generate(app, selected);
  put(app.root, settings);
  const exclude = join(app.root, '.git/info/exclude');
  const before = readFileSync(exclude, 'utf8');
  const taken = await app.take(resultId);
  assert.equal(taken.status, 409);
  assert.match(taken.body.error, guides.untracked);
  assert.match(taken.body.error, /同じ変更案のまま/);
  assert.equal(readFileSync(exclude, 'utf8'), before);
  appendFileSync(exclude, '.claude/\n');
  const change = (await app.take(resultId)).body;
  const ids = change.blocks.map((block) => block.id);
  put(app.root, 'local.txt', secret);
  const stopped = await app.approve(change, ids);
  assert.equal(stopped.status, 409);
  assert.equal(stopped.body.unsettled, true);
  assert.match(stopped.body.error, /編集後に未ステージ（1 件）\n・「local\.txt」/);
  assert.equal(readFileSync(join(app.root, 'note.txt'), 'utf8'), 'initial\n');
  git(app.root, 'restore', '--', 'local.txt');
  const done = await app.approve(change, ids);
  assert.equal(done.body.status, 'applied', JSON.stringify(done.body));
});

test('送信の直前と回答の受信中に現れたファイルも案内し、名前を記録と送信に残さない', async (t) => {
  const app = await start(t);
  await analyze(app, selected);
  const [draft, { confirmation }] = await app.review(selected);
  put(app.root, settings);
  const send = { ...draft, action: 'send', approved: true, confirmation };
  const refused = await app.call(chat, send);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, guides.untracked);
  assert.equal(app.sent.length, 0);
  rmSync(join(app.root, '.claude'), { recursive: true });
  const arrived = propose('note.txt');
  Object.defineProperty(arrived, 'toJSON', {
    value() {
      put(app.root, settings);
      return { ...this };
    },
  });
  const late = await app.send({ ...selected, request: '受信中' }, arrived);
  assert.deepEqual([late.status, late.failure], ['invalid', 'stale']);
  assert.match(late.caution, guides.untracked);
  // 送信後なので、未送信とは案内しない。
  assert.match(late.caution, /^回答は届きました/);
  assert.doesNotMatch(late.caution, /送信・適用はしていません/);
  assert.ok(!stored(app).includes('.claude'));
  assert.ok(!JSON.stringify(app.sent).includes('.claude'));
});

test('原因が別の停止には案内を出さず、両方ある場合は分析のやり直しも伝える', async (t) => {
  const app = await start(t);
  await analyze(app, selected);
  put(app.root, 'other.txt');
  commit(app.root, 'other.txt');
  const moved = await preview(app, selected);
  assert.equal(moved.status, 409);
  assert.match(moved.body.error, general);
  assert.equal(moved.body.unsettled, undefined);
  put(app.root, settings);
  const both = await preview(app, selected);
  assert.match(both.body.error, guides.untracked);
  assert.match(both.body.error, /コミットやステージの内容も変わっています[\s\S]*影響分析から/);
  rmSync(join(app.root, '.claude'), { recursive: true });
  await analyze(app, selected);
  assert.equal((await preview(app, selected)).status, 200);
});

test('CLI の計画開始・提案と画面の工程承認も原因を示し、除外だけなら続けられる', async (t) => {
  const { repo, aux } = setup(t);
  const plan = planFile(aux);
  const fails = (...args) => {
    try {
      run(repo, ...args);
    } catch (error) {
      return error.stderr;
    }
    assert.fail('停止しませんでした');
  };
  put(repo, settings);
  put(repo, 'note.txt');
  const first = fails('start', plan);
  assert.match(first, /開始時はコミット済みで変更のない/);
  assert.match(first, guides.untracked);
  assert.match(first, /編集後に未ステージ（1 件）\n・「note\.txt」/);
  assert.ok(!first.includes(secret));
  git(repo, 'add', 'note.txt');
  rmSync(join(repo, '.claude'), { recursive: true });
  assert.match(fails('start', plan), /ステージ済みで未コミット（1 件）\n・「note\.txt」/);
  git(repo, 'reset', '-q', '--hard');
  run(repo, 'start', plan);
  const file = patch(aux, repo, 'initial\n', 'edit\n');
  put(repo, settings);
  assert.match(fails('propose', 'prepare', file), guides.untracked);
  const { request, apply } = await launch(t, repo);
  rmSync(join(repo, '.claude'), { recursive: true });
  run(repo, 'propose', 'prepare', file);
  const { digest } = (await (await request('/api/state')).json()).plan.steps[0];
  put(repo, settings);
  const stopped = await apply('prepare', digest);
  assert.equal(stopped.status, 409);
  const body = await stopped.json();
  assert.match(body.error, guides.untracked);
  assert.match(body.error, /archive <repo> --unfinished/);
  appendFileSync(join(repo, '.git/info/exclude'), '.claude/\n');
  assert.equal((await apply('prepare', digest)).status, 200);
});

test('別の作業ツリーが案件の場合も、有効な除外ファイルの場所を示す', async (t) => {
  const { repo, aux } = setup(t);
  const linked = join(aux, 'linked');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', linked);
  put(linked, settings);
  let message;
  try {
    run(linked, 'start', planFile(aux));
  } catch (error) {
    message = error.stderr;
  }
  const path = /この案件では「(.+)」/.exec(message)[1].replaceAll('\\\\', '\\');
  appendFileSync(path, '.claude/\n');
  run(linked, 'start', planFile(aux));
  assert.equal(execFileSync('git', ['-C', linked, 'status', '--porcelain'], { encoding: 'utf8' }), '');
});

test('サブモジュールの変更は、その中で直す方法と、版を登録する方法を状態ごとに示す', async (t) => {
  const source = setup(t);
  const app = await start(t, (root) => {
    git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source.repo, 'vendor/sub');
    commit(root, 'vendor/sub', '.gitmodules');
  });
  const sub = join(app.root, 'vendor/sub');
  await analyze(app, selected);
  const stop = async () => {
    const { status, body } = await preview(app, selected);
    assert.equal(status, 409);
    assert.match(body.error, /サブモジュール[^\n]*（1 件）\n・「vendor\/sub」/);
    assert.doesNotMatch(body.error, /編集後に未ステージ（/);
    return body.error;
  };
  const passes = async () => assert.equal((await preview(app, selected)).status, 200);
  // 中の編集は、中で元に戻せば続けられる。
  put(sub, 'note.txt');
  assert.match(await stop(), /サブモジュールの中で/);
  git(sub, 'restore', 'note.txt');
  await passes();
  // 中の未登録は、中の除外に加えれば続けられる。
  put(sub, 'memo.txt');
  const inside = await stop();
  assert.match(inside, /サブモジュールの中で.*除外/);
  assert.ok(!inside.includes('memo.txt') && !inside.includes(secret));
  appendFileSync(git(sub, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude').trim(), 'memo.txt\n');
  await passes();
  // 中でコミットすると版が変わる。登録した版に戻すか、案件側でもコミットする。
  put(sub, 'note.txt', 'next\n');
  commit(sub, 'note.txt');
  const moved = await stop();
  assert.match(moved, /git submodule update/);
  assert.doesNotMatch(moved, /サブモジュールの中で/);
  const next = git(sub, 'rev-parse', 'HEAD').trim();
  git(app.root, 'submodule', 'update', '-q', '--', 'vendor/sub');
  await passes();
  git(sub, 'checkout', '-q', next);
  commit(app.root, 'vendor/sub');
  await analyze(app, selected);
  await passes();
});

test('記号を含む名前は、案内どおりに \\ を付けて除外に書くと続けられる', async (t) => {
  const app = await start(t);
  await analyze(app, selected);
  const exclude = join(app.root, '.git/info/exclude');
  put(app.root, 'memo[1].txt');
  const { body } = await preview(app, selected);
  assert.match(body.error, /記号[^\n]*直前に「\\」/);
  appendFileSync(exclude, 'memo[1].txt\n');
  assert.equal((await preview(app, selected)).status, 409);
  appendFileSync(exclude, 'memo\\[1].txt\n');
  for (const name of ['#memo', '!memo']) {
    put(app.root, name);
    assert.match((await preview(app, selected)).body.error, /記号/);
    appendFileSync(exclude, '\\' + name + '\n');
  }
  assert.equal((await preview(app, selected)).status, 200);
  put(app.root, 'plain#.txt');
  assert.doesNotMatch((await preview(app, selected)).body.error, /記号/);
});

test('退避の件数を出す設定でも名前のない原因を示さず、# で始まるファイルでは止まる', async (t) => {
  const app = await start(t, (root) => {
    commit(root, '.');
    put(root, 'kept.txt');
    git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'stash', '-qu');
    for (const key of ['showStash', 'branch', 'aheadBehind']) git(root, 'config', 'status.' + key, 'true');
  });
  await analyze(app, selected);
  const now = async () => (await app.ok('/api/state')).unsettled;
  // 退避があるだけでは止まらない。
  assert.equal(await now(), '');
  assert.equal((await preview(app, selected)).status, 200);
  put(app.root, 'memo.txt');
  for (const text of [await now(), (await preview(app, selected)).body.error]) {
    assert.match(text, /Git に未登録（1 件）\n・「memo\.txt」/);
    assert.doesNotMatch(text, /「」|編集後に未ステージ（/);
  }
  rmSync(join(app.root, 'memo.txt'));
  for (const name of ['#memo', '# stash 1']) {
    put(app.root, name);
    assert.ok((await now()).includes('Git に未登録（1 件）\n・「' + name + '」'));
    const stopped = await preview(app, selected);
    assert.equal(stopped.status, 409);
    assert.ok(stopped.body.error.includes('・「' + name + '」'));
    rmSync(join(app.root, name));
  }
  put(app.root, '# stash 1', 'first\n');
  commit(app.root, '# stash 1');
  put(app.root, '# stash 1');
  assert.match(await now(), /^編集後に未ステージ（1 件）\n・「# stash 1」/);
});

test('状態の取得は今も止まる原因だけを返し、競合を解消済みと扱わない', async (t) => {
  const app = await start(t);
  const now = async () => (await app.ok('/api/state')).unsettled;
  assert.equal(await now(), '');
  put(app.root, settings);
  assert.match(await now(), guides.untracked);
  git(app.root, 'add', '-f', settings);
  assert.equal(await now(), '');
  git(app.root, 'reset', '-q', '--hard');
  const main = git(app.root, 'branch', '--show-current').trim();
  git(app.root, 'switch', '-qc', 'side');
  put(app.root, 'note.txt', 'side\n');
  commit(app.root, 'note.txt');
  git(app.root, 'switch', '-q', main);
  put(app.root, 'note.txt', 'main\n');
  commit(app.root, 'note.txt');
  assert.throws(() => git(app.root, '-c', 'user.name=T', '-c', 'user.email=t@example.test', 'merge', 'side'));
  assert.match(await now(), /競合/);
});
