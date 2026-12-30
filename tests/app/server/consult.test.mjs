import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync, linkSync } from 'node:fs';
import { join } from 'node:path';
import { handle } from '../../../app/server/ai-rules.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import { fixture } from '../../helpers/ai-provider.mjs';
import { attachSpec } from '../../helpers/chat-candidates.mjs';
import { git } from '../../helpers/review.mjs';

function setup(t) {
  const { c } = fixture(t);
  updateProjects(c, (db) => {
    const project = db.projects[0];
    delete project.impacts;
    delete project.aiRules;
    attachSpec(project);
  });
  const calls = [];
  const client = {
    ticket: () => 'synthetic',
    send: async (reserve) => {
      const { payload, validate } = reserve();
      calls.push(payload);
      return {
        result: { status: 'success', text: validate(JSON.stringify({ answer: '提案 <img>' })) },
      };
    },
  };
  const input = {
    projectId: 'PROJECT-a',
    taskId: 'TASK-a',
    ai: 'Codex',
    request: 'いま設定されているタスク読めている？',
    action: 'preview',
    sourceIds: ['TASK-a', 'SPEC-a'],
  };
  const run = async (body, query = 'consult') =>
    handle(
      {
        c,
        method: body ? 'POST' : 'GET',
        url: new URL('http://localhost/api/ai-rules/instructions?' + query),
        body,
      },
      undefined,
      undefined,
      undefined,
      client,
    );
  return { run, input, c, calls };
}

test('相談は確認したタスク・関連仕様だけを送信し、変更用の指示と結果を発行しない', async (t) => {
  const { run, input, c, calls } = setup(t);
  const before = readProjects(c);
  const preview = await run(input);
  assert.match(preview.payload.text, /見出しを短くする/);
  assert.doesNotMatch(preview.payload.text, /原本を送信|短くする.*規約|initial/);
  const send = { ...input, action: 'send', confirmation: preview.confirmation, approved: true };
  await assert.rejects(run({ ...send, approved: false }));
  await assert.rejects(run({ ...send, chatStage: 'generate' }));
  await assert.rejects(run(send, 'chat'));
  await assert.rejects(run(send, 'consult&chat'));
  assert.equal(calls.length, 0);
  assert.deepEqual(await run(send), {
    status: 'answered',
    answer: '提案 <img>',
    traceId: preview.traceId,
    delivery: 'received',
  });
  assert.deepEqual(calls, [preview.payload]);
  await assert.rejects(run(send), /使用済み/);
  assert.deepEqual(readProjects(c), before);
});

test('参照・質問・タスク変更と秘密情報を拒否する', async (t) => {
  const { run, input, c, calls } = setup(t);
  const send = async () => ({
    ...input,
    action: 'send',
    approved: true,
    confirmation: (await run(input)).confirmation,
  });
  await assert.rejects(run({ ...(await send()), request: '別の質問' }));
  await assert.rejects(run({ ...(await send()), taskId: 'TASK-b' }));
  const pending = await send();
  updateProjects(c, (db) => {
    db.projects[0].documents[0].content += '改訂';
  });
  await assert.rejects(run(pending));
  await assert.rejects(run({ ...input, request: 'password=private' }));
  updateProjects(c, (db) => {
    db.projects[0].documents[0].content = 'token=private';
  });
  await assert.rejects(run(input));
  assert.equal(calls.length, 0);
});

test('一覧と確認は選択案件の通常の追跡ファイルに限定してリンクや未追跡・秘密を除外する', async (t) => {
  const { run, input, c, calls } = setup(t);
  const root = c.root;
  const outside = join(root, '..', 'outside-' + root.split(/[\\/]/).at(-1));
  mkdirSync(outside);
  t.after(async () =>
    (await import('node:fs/promises')).rm(outside, { recursive: true, force: true }),
  );
  writeFileSync(join(outside, 'other.txt'), 'outside');
  linkSync(join(outside, 'other.txt'), join(root, 'hard.txt'));
  git(root, 'add', 'hard.txt');
  git(
    root,
    'update-index',
    '--add',
    '--cacheinfo',
    '100644',
    git(root, 'rev-parse', ':note.txt').trim(),
    'linked/other.txt',
  );
  symlinkSync(outside, join(root, 'linked'), 'junction');
  writeFileSync(join(root, 'untracked.txt'), 'untracked');
  const listing = await run(undefined, 'tracked');
  assert.ok(listing.paths.includes('note.txt'));
  for (const path of [
    '../outside',
    '.env',
    'untracked.txt',
    'hard.txt',
    'linked/other.txt',
    join(outside, 'other.txt'),
  ]) {
    assert.ok(!listing.paths.includes(path));
    await assert.rejects(run({ ...input, targetPaths: [path] }));
  }
  for (const path of ['config.txt', 'binary.txt'])
    await assert.rejects(run({ ...input, targetPaths: [path] }));
  const draft = { ...input, targetPaths: ['note.txt'] };
  const preview = await run(draft);
  assert.match(preview.payload.text, /initial/);
  writeFileSync(join(root, 'note.txt'), 'changed');
  await assert.rejects(
    run({ ...draft, action: 'send', approved: true, confirmation: preview.confirmation }),
  );
  assert.equal(calls.length, 0);
});
